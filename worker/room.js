// One game room as a Cloudflare Durable Object: the same Room logic as the Node relay
// (shared/room.js), around hibernating WebSockets.
//
// A Durable Object can be evicted from memory between messages, so everything the room
// knows (its key, the last snapshot, the photos, the backup, when it was last used) lives
// in the object's own storage, and the sockets keep their role in an attachment. On the
// next message the room is rebuilt from both.
import { DurableObject } from 'cloudflare:workers';
import { Room, IDLE_MS, MISSES, addMiss, tooManyMisses, tooManyRooms } from '../shared/room.js';

const randomKey = () => {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
// Each photo is its own key: one ~1024px JPEG per value stays well inside the storage limits.
const SAVED = ['code', 'key', 'view', 'viewAt', 'photo0', 'photo1', 'backup', 'touched'];

export class FFRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.conns = new Map();
    // Pings are answered without waking the room, so an idle game costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  conn(ws) {
    let c = this.conns.get(ws);
    if (!c) {
      c = {
        ws,
        role: null,
        send: (obj) => { try { ws.send(JSON.stringify(obj)); } catch (e) { /* closed */ } },
        close: () => { try { ws.close(4000, 'replaced'); } catch (e) { /* closed */ } },
      };
      this.conns.set(ws, c);
    }
    return c;
  }

  // The Room as it was before any hibernation: stored state plus the sockets still open.
  async load() {
    if (this.room) return this.room;
    const s = await this.ctx.storage.get(SAVED);
    if (!s.get('code')) return null;
    const room = new Room(s.get('code'), { makeKey: randomKey });
    room.key = s.get('key') ?? null;
    room.view = s.get('view') ?? null;
    room.viewAt = s.get('viewAt') ?? 0;
    room.photos = [s.get('photo0') ?? null, s.get('photo1') ?? null];
    room.backup = s.get('backup') ?? null;
    room.touched = s.get('touched') ?? Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const c = this.conn(ws);
      c.role = (ws.deserializeAttachment() || {}).role || null;
      if (c.role === 'host') room.host = c;
      else if (c.role === 'tv') room.tvs.add(c);
    }
    this.room = room;
    return room;
  }

  // Writes only what a message changed (a photo is large; a snapshot is not).
  async save(room, what) {
    const v = { touched: room.touched };
    if (!what || what === 'join') v.key = room.key;
    if (what === 'view') { v.view = room.view; v.viewAt = room.viewAt; }
    if (what === 'backup') v.backup = room.backup;
    if (what === 'photo') { v.photo0 = room.photos[0]; v.photo1 = room.photos[1]; }
    await this.ctx.storage.put(v);
    await this.ctx.storage.setAlarm(room.touched + IDLE_MS);
  }

  async fetch(request) {
    const url = new URL(request.url);
    // A TV making a new room: claim this code unless a live room already has it.
    if (url.pathname === '/init') {
      const touched = await this.ctx.storage.get('touched');
      if (touched && Date.now() - touched < IDLE_MS) return new Response('taken', { status: 409 });
      await this.ctx.storage.deleteAll();
      const now = Date.now();
      await this.ctx.storage.put({ code: url.searchParams.get('code'), touched: now });
      await this.ctx.storage.setAlarm(now + IDLE_MS);
      this.room = null;
      return new Response('ok');
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    // A socket for a code no room holds is a wrong code: count it against the address.
    if (!(await this.ctx.storage.get('code'))) await guard(this.env).miss(request.headers.get('cf-connecting-ip') || '');
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const c = this.conn(ws);
    const room = await this.load();
    if (!room) { c.send({ t: 'error', reason: 'nocode' }); try { ws.close(1000, 'no such room'); } catch (e) { /* closed */ } return; }
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch (e) { c.send({ t: 'error', reason: 'bad' }); return; }
    if (!msg || typeof msg !== 'object') return;
    if (!c.role && msg.t !== 'ping') {
      if (room.join(c, msg)) ws.serializeAttachment({ role: c.role });
      await this.save(room, 'join');
      return;
    }
    room.receive(c, msg);
    if (msg.t === 'view' || msg.t === 'photo' || msg.t === 'backup') await this.save(room, msg.t);
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }
  async gone(ws) {
    const room = await this.load();
    if (room) { const cleared = room.leave(this.conn(ws)); await this.save(room, cleared ? 'photo' : undefined); }
    this.conns.delete(ws);
  }

  // Twelve hours after the last use, the room is dropped and its sockets closed.
  async alarm() {
    const touched = await this.ctx.storage.get('touched');
    if (touched && Date.now() - touched < IDLE_MS) { await this.ctx.storage.setAlarm(touched + IDLE_MS); return; }
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(1001, 'room expired'); } catch (e) { /* closed */ } }
    await this.ctx.storage.deleteAll();
    this.room = null;
    this.conns.clear();
  }
}

export const guard = (env) => env.GUARD.get(env.GUARD.idFromName('misses'));

// Wrong room codes and new rooms per address, for the whole site: one small object, so every room
// shares the counts. Wrong codes are keyed by the address, new rooms by 'room:' + the address.
export class Guard extends DurableObject {
  async blocked(ip) { return tooManyMisses(await this.ctx.storage.get(ip)); }
  async miss(ip) { await this.count(ip); }
  // True when this address may make another room (and counts it); false once it has made its 20.
  async newRoom(ip) {
    const key = 'room:' + ip;
    if (tooManyRooms(await this.ctx.storage.get(key))) return false;
    await this.count(key);
    return true;
  }
  async count(key) {
    await this.ctx.storage.put(key, addMiss(await this.ctx.storage.get(key)));
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + MISSES.windowMs);
  }
  // Forgets counts whose hour is over.
  async alarm() {
    const now = Date.now(), all = await this.ctx.storage.list();
    const old = [...all].filter(([, e]) => now - e.since >= MISSES.windowMs).map(([ip]) => ip);
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));
    if (all.size > old.length) await this.ctx.storage.setAlarm(now + MISSES.windowMs);
  }
}
