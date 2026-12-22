// The room logic on its own, with fake connections: who may drive, what a TV is
// sent, Resume, and dropping idle rooms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, Rooms, newCode, normalCode, CODE_ALPHABET, IDLE_MS, MISSES, NEW_ROOMS, addMiss, tooManyMisses, tooManyRooms } from '../../shared/room.js';
import { WebSocket } from 'ws';
import { createServer } from '../server.js';

const conn = () => { const c = { role: null, got: [], closed: false }; c.send = (m) => c.got.push(m); c.close = () => { c.closed = true; }; return c; };
const last = (c) => c.got[c.got.length - 1];
let n = 0;
const room = (now = () => 0) => new Room('ABCD', { now, makeKey: () => 'key' + (++n) });

test('codes are four letters with no I or O', () => {
  for (let i = 0; i < 500; i++) {
    const c = newCode();
    assert.match(c, /^[A-Z]{4}$/);
    assert.ok(!/[IO]/.test(c));
  }
  assert.ok(!CODE_ALPHABET.includes('I') && !CODE_ALPHABET.includes('O'));
  assert.equal(normalCode(' ab-cd '), 'ABCD');
  assert.equal(normalCode('AB1D'), null);
  assert.equal(normalCode('ABCO'), null);
});

test('the first iPad gets the key; another device without it cannot drive', () => {
  const r = room(), ipad = conn(), other = conn(), tv = conn();
  r.join(tv, { t: 'tv' });
  assert.ok(r.join(ipad, { t: 'host' }));
  const key = last(ipad).key;
  assert.ok(key);
  assert.equal(r.join(other, { t: 'host' }), false);
  assert.deepEqual(last(other), { t: 'error', reason: 'taken' });
  assert.equal(r.join(other, { t: 'host', key: 'guess' }), false);
  // A TV can't push a view either.
  r.receive(tv, { t: 'view', view: { phase: 'board', q: 'hacked' } });
  assert.equal(r.view, null);
});

test('the iPad view reaches every TV, and a late TV gets the latest at once', () => {
  const r = room(), ipad = conn(), tv1 = conn();
  r.join(tv1, { t: 'tv' });
  r.join(ipad, { t: 'host' });
  r.receive(ipad, { t: 'view', view: { phase: 'board', strikes: 1 } });
  assert.deepEqual(last(tv1), { t: 'view', view: { phase: 'board', strikes: 1 } });
  r.receive(ipad, { t: 'photo', team: 1, data: 'data:image/jpeg;base64,AAAA' });
  const tv2 = conn();
  r.join(tv2, { t: 'tv' });
  const j = last(tv2);
  assert.equal(j.t, 'joined'); assert.equal(j.hostOnline, true);
  assert.deepEqual(j.view, { phase: 'board', strikes: 1 });
  assert.deepEqual(j.photos, [null, 'data:image/jpeg;base64,AAAA']);
});

test('TVs hear when the iPad goes and comes back, and the same key takes over', () => {
  const r = room(), ipad = conn(), tv = conn();
  r.join(tv, { t: 'tv' }); r.join(ipad, { t: 'host' });
  const key = last(ipad).key;
  r.leave(ipad);
  assert.deepEqual(last(tv), { t: 'host', online: false });
  const again = conn();
  assert.ok(r.join(again, { t: 'host', key }));
  assert.deepEqual(last(tv), { t: 'host', online: true });
  // A second tab with the key replaces the first; the old one is closed and ignored.
  const third = conn();
  r.join(third, { t: 'host', key });
  assert.equal(again.closed, true);
  r.receive(again, { t: 'view', view: { phase: 'end' } });
  assert.equal(r.view, null);
});

test('Resume: the backup comes back with a summary first', () => {
  const r = room(), ipad = conn();
  r.join(ipad, { t: 'host' });
  const key = last(ipad).key;
  const state = { teams: [{ name: 'Team Tinsel', score: 120 }, { name: 'In-laws', score: 80 }], qi: 4, phase: 'board', questions: [{}, {}, {}, {}, {}, {}] };
  r.receive(ipad, { t: 'backup', state });
  r.leave(ipad);
  const fresh = conn();
  r.join(fresh, { t: 'host', key });
  assert.deepEqual(last(fresh).backup, { teams: ['Team Tinsel', 'In-laws'], scores: [120, 80], question: 5, questions: 6, phase: 'board' });
  r.receive(fresh, { t: 'resume' });
  assert.deepEqual(last(fresh).state, state);
});

test('oversized or malformed messages are refused', () => {
  const r = room(), ipad = conn();
  r.join(ipad, { t: 'host' });
  r.receive(ipad, { t: 'view', view: { big: 'x'.repeat(20000) } });
  assert.deepEqual(last(ipad), { t: 'error', reason: 'big' });
  r.receive(ipad, { t: 'photo', team: 0, data: 'javascript:alert(1)' });
  assert.equal(r.photos[0], null);
});

test('rooms are separate, and idle ones are dropped after 12 hours', () => {
  let t = 0;
  const rooms = new Rooms({ now: () => t, makeKey: () => 'k' });
  const a = rooms.create(), b = rooms.create();
  assert.notEqual(a.code, b.code);
  const ipadA = conn(), tvB = conn();
  a.join(ipadA, { t: 'host' }); b.join(tvB, { t: 'tv' });
  a.receive(ipadA, { t: 'view', view: { q: 'A only' } });
  assert.equal(b.view, null);
  assert.ok(!tvB.got.some((m) => m.t === 'view'));
  t = IDLE_MS - 1; b.touch();
  t = IDLE_MS + 10; rooms.sweep();
  assert.equal(rooms.get(a.code), null);
  assert.ok(rooms.get(b.code));
  assert.equal(ipadA.closed, true);
});

test('a finished game drops its photos once nobody is left; a game in progress keeps them', () => {
  const r = room(), ipad = conn(), tv = conn();
  r.join(ipad, { t: 'host' }); r.join(tv, { t: 'tv' });
  r.receive(ipad, { t: 'photo', team: 0, data: 'data:image/jpeg;base64,AAA' });
  r.receive(ipad, { t: 'view', view: { phase: 'board' } });
  assert.equal(r.leave(ipad), false); assert.equal(r.leave(tv), false);
  assert.ok(r.photos[0], 'mid-game, Resume still needs them');
  const back = conn(); r.join(back, { t: 'host', key: r.key });
  r.receive(back, { t: 'view', view: { phase: 'end' } });
  const tv2 = conn(); r.join(tv2, { t: 'tv' });
  assert.equal(r.leave(back), false, 'a TV is still showing the winner');
  assert.ok(r.photos[0]);
  assert.equal(r.leave(tv2), true);
  assert.deepEqual(r.photos, [null, null]);
  const late = conn(); r.join(late, { t: 'tv' });
  assert.deepEqual(last(late).photos, [null, null], 'someone with the code later sees no photos');
});

test('wrong codes: 60 an hour per address, then the window starts again', () => {
  let e = null;
  for (let i = 0; i < MISSES.max - 1; i++) e = addMiss(e, 1000);
  assert.equal(tooManyMisses(e, 1000), false);
  e = addMiss(e, 2000);
  assert.equal(tooManyMisses(e, 2000), true);
  assert.equal(tooManyMisses(e, 1000 + MISSES.windowMs), false);
  assert.deepEqual(addMiss(e, 1000 + MISSES.windowMs), { n: 1, since: 1000 + MISSES.windowMs });
});

test('the relay says "slow" after 60 wrong codes, even for a real room', async () => {
  const { server, rooms } = createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = 'ws://127.0.0.1:' + server.address().port + '/ws';
  const ask = (msg) => new Promise((ok, fail) => {
    const ws = new WebSocket(url);
    ws.on('open', () => ws.send(JSON.stringify(msg)));
    ws.on('message', (d) => { ok(JSON.parse(d)); ws.close(); });
    ws.on('error', fail);
  });
  const real = rooms.create();
  assert.equal((await ask({ t: 'tv', code: real.code })).t, 'joined');
  const wrong = real.code === 'ZZZZ' ? 'YYYY' : 'ZZZZ';
  for (let i = 0; i < MISSES.max; i++) assert.equal((await ask({ t: 'tv', code: wrong })).reason, 'nocode');
  assert.equal((await ask({ t: 'tv', code: wrong })).reason, 'slow');
  assert.equal((await ask({ t: 'tv', code: real.code })).reason, 'slow');
  await new Promise((ok) => server.close(ok));
});

test('new rooms: 20 an hour per address, then the window starts again', () => {
  let e = null;
  for (let i = 0; i < NEW_ROOMS.max - 1; i++) e = addMiss(e, 1000);
  assert.equal(tooManyRooms(e, 1000), false);
  e = addMiss(e, 2000);
  assert.equal(tooManyRooms(e, 2000), true);
  assert.equal(tooManyRooms(e, 1000 + NEW_ROOMS.windowMs), false);
});

test('the relay answers 429 after 20 new rooms from one address, and other addresses still get rooms', async () => {
  const { server } = createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = 'http://127.0.0.1:' + server.address().port;
  const make = (ip) => fetch(base + '/api/rooms', { method: 'POST', headers: { 'cf-connecting-ip': ip } });
  for (let i = 0; i < NEW_ROOMS.max; i++) assert.equal((await make('203.0.113.7')).status, 201);
  const over = await make('203.0.113.7');
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: 'slow' });
  assert.equal((await make('203.0.113.8')).status, 201, 'another network is not affected');
  await new Promise((ok) => server.close(ok));
});

test('a TV that joins late is told how old the snapshot is, so its answer timer is right', () => {
  let t = 1000;
  const room = new Room('ABCD', { now: () => t, makeKey: () => 'k' });
  const conn = () => ({ got: [], send(m) { this.got.push(m); }, close() {} });
  const early = conn(); room.join(early, { t: 'tv' });
  assert.equal(early.got[0].age, 0);                 // nothing shown yet
  const ipad = conn(); room.join(ipad, { t: 'host' });
  room.receive(ipad, { t: 'view', view: { phase: 'board' } });
  t += 12000; room.receive(ipad, { t: 'ping' }); room.receive(ipad, { t: 'backup', state: {} });
  const late = conn(); room.join(late, { t: 'tv' });
  assert.equal(late.got[0].age, 12000);              // only a new snapshot restarts it
  room.receive(ipad, { t: 'view', view: { phase: 'board' } });
  const later = conn(); room.join(later, { t: 'tv' });
  assert.equal(later.got[0].age, 0);
});
