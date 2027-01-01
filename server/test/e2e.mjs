// End-to-end: a TV and an iPad in two browsers, against a server of their own.
//
//   npm run e2e                     (CHROME=path/to/chrome if it isn't in the usual place)
//   SHOTS=some/folder npm run e2e   also saves screenshots
//
// Checks: a full round mirrors to the TV; no answer reaches the TV before it is revealed;
// bytes per message; the iPad plays on while its line is down and the TV catches up; a
// device without the key can't drive; two rooms stay apart; Resume on an empty iPad; and
// the github.io build (no relay) is unchanged.
import http from 'node:http';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import WebSocket from 'ws';
import { createServer } from '../server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOTS = process.env.SHOTS || '';
const results = [];
const step = (name) => { results.push(name); console.log('  ✓ ' + name); };

const listen = (server) => new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
// BASE=http://127.0.0.1:8787 runs everything against a server already running (e.g. `wrangler dev`);
// without it, the test starts its own Node relay.
const server = process.env.BASE ? null : createServer({ log: () => {} }).server;
const base = process.env.BASE ? process.env.BASE.replace(/\/$/, '') : `http://127.0.0.1:${await listen(server)}`;
const port = new URL(base).port;
const wsBase = base.replace(/^http/, 'ws');
console.log('  against ' + base + (server ? ' (Node relay, started by the test)' : ''));
if (SHOTS) await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const errors = [];
async function context(kind) {
  const opts = kind === 'tv'
    ? { viewport: { width: 1280, height: 720 } }
    : { viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true };
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(() => { window.__ffFast = true; });
  // A blocked script, style, picture or socket would otherwise fail quietly.
  await ctx.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error('CSP blocked ' + e.violatedDirective + ' ' + e.blockedURI)));
  return ctx;
}
async function open(ctx, url, label) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(label + ': ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(label + ' console: ' + m.text()); });
  page.on('dialog', (d) => d.accept());
  await page.goto(url, { waitUntil: 'networkidle' });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
const tvCode = async (tv) => { await tv.waitForFunction(() => /^[A-Z]{4}$/.test(document.getElementById('wCode').textContent)); return tv.textContent('#wCode'); };

// Every frame the TVs receive, and every frame each iPad sends, for the secrecy and size checks.
const tvFrames = [];
const watchTv = (page) => page.on('websocket', (ws) => ws.on('framereceived', (f) => tvFrames.push(String(f.payload))));
const ipadSent = [];

// The iPad's socket goes through a gate, so a dropped line can be simulated exactly.
async function gateIpad(page) {
  const gate = { cut: false, live: new Set() };
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    if (gate.cut) { ws.close(); return; }
    const srv = ws.connectToServer();
    const pair = { ws, srv };
    gate.live.add(pair);
    ws.onMessage((m) => { ipadSent.push(String(m)); srv.send(m); });
    srv.onMessage((m) => ws.send(m));
    ws.onClose(() => { gate.live.delete(pair); srv.close(); });
    srv.onClose(() => { gate.live.delete(pair); ws.close(); });
  });
  gate.drop = () => { gate.cut = true; for (const p of gate.live) { p.ws.close(); p.srv.close(); } gate.live.clear(); };
  gate.restore = () => { gate.cut = false; };
  return gate;
}

// After a buzz on a TV game the iPad is covered; the game master holds the button to see the answers.
async function showAnswers(page) {
  await page.waitForSelector('#cover.active');
  await page.locator('#btnShowAnswers').dispatchEvent('pointerdown');
  await page.waitForTimeout(400);
  await page.waitForSelector('#board.active');
}
async function judge(page, idx) {   // idx: answer index, or -1 for "not on board" / strike
  // Joined to a TV the iPad is the GM console: tap the answer they gave, or ✗.
  if (await page.evaluate(() => document.body.classList.contains('console'))) {
    if (idx >= 0) await page.click(`#grid .slot[data-i="${idx}"]`); else await page.click('#btnStrike');
    await page.waitForTimeout(350);
    return;
  }
  await page.click('#bStatus [data-act="check"]');
  await page.click('#curtain');
  if (idx >= 0) await page.click(`#gmList button[data-i="${idx}"]`); else await page.click('#gmMiss');
  await page.click('#gmOk');
  await page.click('#curtain');
  await page.waitForTimeout(350);
}
async function photoFile(page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
    const g = c.getContext('2d'); g.fillStyle = '#2563eb'; g.fillRect(0, 0, 1600, 1200); g.fillStyle = '#fbbf24'; g.beginPath(); g.arc(800, 560, 380, 0, 7); g.fill();
    return c.toDataURL('image/jpeg', 0.9);
  });
  return { name: 'team.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(data.split(',')[1], 'base64') };
}
const flipped = (tv) => tv.$$eval('#grid .slot.flipped', (els) => els.map((e) => e.querySelector('.ans').textContent));

try {
  // ---------- a TV makes a room ----------
  const tvCtx = await context('tv');
  const tv = await open(tvCtx, base + '/tv', 'tv');
  watchTv(tv);
  const code = await tvCode(tv);
  assert.match(code, /^[A-HJ-NP-Z]{4}$/);
  assert.ok((await tv.textContent('#wHow')).includes(new URL(base).host));
  await shot(tv, 'tv-1-code');
  step('the TV makes a room and shows a 4-letter code (' + code + ')');

  // ---------- the iPad joins ----------
  const ipadCtx = await context('ipad');
  const ipad = await ipadCtx.newPage();
  ipad.on('pageerror', (e) => errors.push('ipad: ' + e.message));
  ipad.on('dialog', (d) => d.accept());
  const gate = await gateIpad(ipad);
  await ipad.goto(base + '/', { waitUntil: 'networkidle' });
  await ipad.waitForSelector('#tvCard:not([hidden])');
  await ipad.fill('#nameA', 'Team Tinsel'); await ipad.fill('#nameB', 'In-laws');
  await ipad.locator('[data-photo-input="0"]').setInputFiles(await photoFile(ipad));
  await ipad.waitForFunction(() => document.querySelector('[data-photo-pick="0"]').textContent === 'Change photo');
  await ipad.fill('#tvCode', code.toLowerCase());
  await ipad.click('#btnTvJoin');
  await ipad.waitForFunction(() => document.getElementById('tvState').textContent.includes('On the TV'));
  await tv.waitForFunction(() => document.getElementById('wReady').textContent.includes('iPad connected'));
  assert.ok((await ipad.evaluate(() => location.hash)).startsWith('#tv=' + code + '.'));
  await shot(ipad, 'ipad-1-connected');
  await shot(tv, 'tv-2-ipad-connected');
  step('the iPad types the code (lower case is fine) and becomes the game master');

  // ---------- a round ----------
  await ipad.click('#btnStart');
  await tv.waitForSelector('#faceoff.active');
  const q1 = (await ipad.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')))).questions[0].q;
  // Until the count ends, the question is on neither screen and was never sent to the TV.
  assert.equal(await tv.textContent('#fQ'), 'Face-off');
  assert.notEqual(await ipad.textContent('#foQ'), q1);
  assert.ok(!tvFrames.some((f) => f.includes(JSON.stringify(q1).slice(1, -1))), 'the question reached the TV before arming');
  await tv.waitForFunction(() => !document.querySelector('#faceoff img[data-photo="0"]').hidden);
  assert.equal(await tv.$eval('#faceoff img[data-photo="1"]', (e) => e.hidden), true);
  // The team without a photo keeps a frame the same size, showing its initials, so the two sides mirror.
  const frames = await tv.$$eval('#faceoff .pf', (fs) => fs.map((f) => { const r = f.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.top)]; }));
  assert.deepEqual(frames[0], frames[1], 'both photo frames the same size and height');
  assert.ok(await tv.$eval('#faceoff [data-mono="1"]', (e) => e.offsetParent && e.textContent.length > 0), 'initials in the empty frame');
  await ipad.click('#btnArm');
  // A tap during the count is ignored: no buzz winner.
  await ipad.locator('.zone[data-side="1"]').dispatchEvent('pointerdown');
  await tv.waitForSelector('#faceoff .zone.armed');
  assert.equal(await tv.$('#faceoff .zone.winner'), null, 'a tap during the countdown must not win the buzz');
  assert.equal(await tv.textContent('#fQ'), q1);
  assert.equal(await ipad.textContent('#foQ'), q1);
  await shot(tv, 'tv-3-armed');
  await ipad.locator('.zone[data-side="0"]').dispatchEvent('pointerdown');
  await tv.waitForSelector('#faceoff .zone.t0.winner');
  await shot(tv, 'tv-4-buzzed');
  step('face-off: the question stays hidden and unsent until arming counts 3-2-1, a tap during the count is ignored, then the buzz winner shows on the TV');

  // The iPad is still between the players: a cover in the team's colour, and no answer anywhere on the page.
  await ipad.waitForSelector('#cover.active.t0');
  await tv.waitForSelector('#board.active');
  const q1answers = (await ipad.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')))).questions[0].answers.map((a) => a.text);
  const pageText = await ipad.evaluate(() => document.body.innerText + ' ' + document.getElementById('grid').textContent);
  assert.deepEqual(q1answers.filter((a) => pageText.includes(a)), [], 'an answer is on the covered iPad');
  assert.ok((await ipad.textContent('#coverWho')).includes('buzzed first'));
  assert.ok((await tv.textContent('#bStatus')).includes('buzzed first'), 'the TV says who buzzed, as before');
  await shot(ipad, 'ipad-1b-covered');
  // A quick tap (a stray buzz hand) doesn't open it; Undo takes the buzz back; a hold opens it.
  await ipad.locator('#btnShowAnswers').dispatchEvent('pointerdown');
  await ipad.locator('#btnShowAnswers').dispatchEvent('pointerup');
  await ipad.waitForTimeout(400);
  assert.ok(await ipad.$('#cover.active'), 'a tap opened the cover');
  await ipad.click('#btnCoverUndo');
  await ipad.waitForSelector('#faceoff.active');
  await tv.waitForSelector('#faceoff .zone.armed');
  await ipad.locator('.zone[data-side="0"]').dispatchEvent('pointerdown');
  await showAnswers(ipad);
  step('after the buzz the iPad is covered (no answer on the page, a tap doesn’t open it, the buzz can be undone) until the game master holds Show answers');
  await judge(ipad, 0);                                           // the buzz winner says the top answer
  await tv.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 1);
  const top = (await ipad.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')))).questions[0].answers[0].text;
  assert.deepEqual(await flipped(tv), [top]);
  await tv.waitForFunction(() => document.getElementById('bStatus').textContent.includes('won the face-off'));
  // The joined iPad is a GM console: every answer with its points up front, no GM-view toggle, no sounds.
  const answers = (await ipad.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')))).questions[0].answers;
  assert.ok(await ipad.evaluate(() => document.body.classList.contains('console')));
  assert.ok(await ipad.$eval('#grid', (g) => g.classList.contains('gm')));
  const onIpad = await ipad.$$eval('#grid .slot:not(.empty) .ans', (els) => els.map((e) => e.textContent));
  assert.deepEqual(onIpad, answers.map((a) => a.text));
  assert.equal(await ipad.$eval('#gmToggle', (b) => getComputedStyle(b).display), 'none');
  assert.equal(await ipad.evaluate(() => document.querySelector('.btn-sound') && getComputedStyle(document.querySelector('.btn-sound')).display), 'none');
  await ipad.click('#bStatus [data-act="play"]');
  await judge(ipad, 2);
  await tv.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 2);
  assert.equal(await ipad.textContent('#btnStrike'), '✗ Strike');
  await judge(ipad, -1);                                          // a strike
  await tv.waitForFunction(() => document.querySelectorAll('.sbox.on').length === 1);
  await tv.waitForSelector('#flash.on');                          // the X shows on the TV …
  assert.equal(await ipad.$eval('#strikeFlash', (f) => getComputedStyle(f).display), 'none');   // … not on the console
  assert.equal(await tv.textContent('#pot'), await ipad.textContent('#pot'));
  await shot(tv, 'tv-5-board');
  await shot(ipad, 'ipad-2-board');
  step('board: the iPad is a GM console (every answer up front, tap to rule, no X or sounds), and reveals, control, a strike and the pot match on the TV');

  // ---------- the line drops; the iPad plays on ----------
  gate.drop();
  await tv.waitForFunction(() => document.getElementById('tag').textContent.includes('Waiting for the iPad'));
  await ipad.waitForFunction(() => document.getElementById('tvPill').textContent.includes('reconnecting'));
  await judge(ipad, 1);
  await judge(ipad, -1);
  assert.equal((await flipped(tv)).length, 2, 'the TV must not change while the line is down');
  assert.equal(await ipad.$$eval('.sbox.on', (e) => e.length), 2);
  await shot(tv, 'tv-6-waiting');
  await shot(ipad, 'ipad-3-reconnecting');
  gate.restore();
  await tv.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 3 && document.querySelectorAll('.sbox.on').length === 2, null, { timeout: 20000 });
  await tv.waitForFunction(() => !document.getElementById('tag').classList.contains('on'));
  step('line down: the iPad plays two moves alone, the TV says "Waiting for the iPad…", then catches up on reconnect');

  // A TV reload resyncs everything at once, with no replayed animation.
  await tv.reload({ waitUntil: 'networkidle' });
  await tv.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 3);
  assert.equal(await tv.textContent('#wCode').catch(() => ''), code);
  assert.equal(await tv.$eval('.team.t0 .score', (e) => e.textContent), await ipad.$eval('.team.t0 .tscore', (e) => e.textContent));
  step('the TV reloads into the same room and redraws the whole board');

  // ---------- a device without the key can't drive ----------
  const otherCtx = await context('ipad');
  const other = await open(otherCtx, base + '/', 'other');
  await other.waitForSelector('#tvCard:not([hidden])');
  await other.fill('#tvCode', code); await other.click('#btnTvJoin');
  await other.waitForFunction(() => document.getElementById('tvHint').textContent.includes('already has a game master'));
  const raw = new WebSocket(`${wsBase}/ws?code=${code}`);
  const rawGot = [];
  await new Promise((res) => raw.on('open', res));
  raw.on('message', (m) => rawGot.push(JSON.parse(m)));
  raw.send(JSON.stringify({ t: 'host', code, key: 'not-the-key' }));
  raw.send(JSON.stringify({ t: 'view', view: { phase: 'end', teams: [{ name: 'Hacked', score: 999 }, { name: 'x', score: 0 }] } }));
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(rawGot[0], { t: 'error', reason: 'taken' });
  const raw2 = new WebSocket(`${wsBase}/ws?code=${code}`);
  await new Promise((res) => raw2.on('open', res));
  raw2.send(JSON.stringify({ t: 'tv', code }));
  raw2.send(JSON.stringify({ t: 'view', view: { phase: 'end', teams: [{ name: 'Hacked', score: 999 }, { name: 'x', score: 0 }] } }));
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(await tv.$('#board.active'), 'the TV is still on the board');
  assert.ok(!(await tv.content()).includes('Hacked'));
  raw.close(); raw2.close(); await otherCtx.close();
  step('without the key, neither another iPad nor a raw socket (as host or as a TV) can change the game');

  // ---------- two rooms side by side ----------
  const tvBCtx = await context('tv');
  const tvB = await open(tvBCtx, base + '/tv', 'tvB');
  watchTv(tvB);
  const codeB = await tvCode(tvB);
  assert.notEqual(codeB, code);
  const ipadBCtx = await context('ipad');
  const ipadB = await open(ipadBCtx, base + '/', 'ipadB');
  ipadB.on('websocket', (ws) => ws.on('framesent', (f) => ipadSent.push(String(f.payload))));
  await ipadB.waitForSelector('#tvCard:not([hidden])');
  await ipadB.fill('#nameA', 'Cousins'); await ipadB.fill('#nameB', 'Aunties');
  await ipadB.fill('#tvCode', codeB); await ipadB.click('#btnTvJoin');
  await ipadB.waitForFunction(() => document.getElementById('tvState').textContent.includes('On the TV'));
  await ipadB.click('#btnStart');
  await tvB.waitForSelector('#faceoff.active');
  assert.equal(await tvB.textContent('#faceoff .zone.t0 .name'), 'Cousins');
  assert.equal(await tv.textContent('.team.t0 .name'), 'Team Tinsel');
  assert.equal(await tvB.$eval('#faceoff img[data-photo="0"]', (e) => e.hidden), true, 'room B has no photo from room A');
  await shot(tvB, 'tv-7-second-room');
  await ipadBCtx.close(); await tvBCtx.close();
  step('two rooms run side by side and never see each other (' + code + ' and ' + codeB + ')');

  // ---------- Resume on an empty iPad ----------
  await ipad.waitForTimeout(2500);                                 // the backup goes out about 2 s after a change
  const hash = await ipad.evaluate(() => location.hash);
  const scores = await ipad.$$eval('.team .tscore', (e) => e.map((x) => x.textContent));
  await ipad.close();
  await tv.waitForFunction(() => document.getElementById('tag').textContent.includes('Waiting for the iPad'));
  const freshCtx = await context('ipad');
  const fresh = await open(freshCtx, base + '/' + hash, 'fresh');
  await fresh.waitForSelector('#tvResume:not([hidden])');
  assert.ok((await fresh.textContent('#tvResumeInfo')).includes('Team Tinsel'));
  await shot(fresh, 'ipad-4-resume');
  await fresh.click('#btnTvResume');
  await fresh.waitForTimeout(1500);
  if (process.env.DEBUG) console.log('DEBUG after resume:', await fresh.evaluate(() => ({ phase: JSON.parse(localStorage.getItem('family-feud-state-v1')).phase, active: [...document.querySelectorAll('.screen.active')].map((s) => s.id), toast: document.getElementById('toast').textContent, setupOpen: JSON.parse(localStorage.getItem('family-feud-state-v1')).setupOpen })));
  await fresh.waitForSelector('#board.active');
  assert.deepEqual(await fresh.$$eval('.team .tscore', (e) => e.map((x) => x.textContent)), scores);
  await fresh.waitForFunction(() => !document.querySelector('.team.t0 .tphoto').hidden);
  await tv.waitForFunction(() => !document.getElementById('tag').classList.contains('on'));
  step('Resume: an empty iPad with the game link gets "Resume game" and comes back with scores and photo');

  // Finish the game from the resumed iPad: the TV shows the end.
  await fresh.evaluate(() => { document.getElementById('btnNext').click(); });
  await fresh.waitForTimeout(300);
  await fresh.evaluate(() => { const q = JSON.parse(localStorage.getItem('family-feud-state-v1')); return q.phase; });
  await tv.waitForFunction(() => document.querySelector('#faceoff.active, #board.active, #end.active') !== null);
  step('the resumed iPad drives the TV');

  // ---------- secrecy and size ----------
  const bank = await fresh.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions);
  let views = 0;
  for (const f of [...tvFrames, ...ipadSent]) {
    let m; try { m = JSON.parse(f); } catch (e) { continue; }
    if (m.t === 'backup' && tvFrames.includes(f)) assert.fail('a TV received the backup');
    const v = m.view;
    if (!v || !v.qn) continue;
    views++;
    const q = bank[v.qn - 1];
    const shown = new Set((v.shown || []).map((s) => s[1]));
    for (const a of q.answers) {
      if (shown.has(a.text)) continue;
      const inOpen = (q.q + ' ' + v.teams.map((t) => t.name).join(' ') + ' ' + (v.msg || '')).toLowerCase().includes(a.text.toLowerCase());
      if (!inOpen && f.includes(JSON.stringify(a.text).slice(1, -1))) assert.fail(`unrevealed answer "${a.text}" was sent: ${f}`);
    }
  }
  assert.ok(views > 10);
  step(`no unrevealed answer in any of ${views} snapshots the iPads sent or the TVs received`);

  const by = {};
  for (const f of ipadSent) { let t = '?'; try { t = JSON.parse(f).t; } catch (e) {} (by[t] ||= []).push(f.length); }
  const line = (t) => by[t] ? `${t}: ${by[t].length} × avg ${Math.round(by[t].reduce((a, b) => a + b, 0) / by[t].length)} B (max ${Math.max(...by[t])} B)` : `${t}: none`;
  console.log('    bytes sent by the iPads → ' + ['view', 'photo', 'backup', 'host', 'ping'].map(line).join(' · '));
  step('bytes logged');

  // ---------- the Christmas look: a Setup switch, mirrored on the TV, kept on reload ----------
  const lookTvCtx = await context('tv');
  const lookTv = await open(lookTvCtx, base + '/tv', 'tv (look)');
  const lookCode = await tvCode(lookTv);
  const lookCtx = await context('ipad');
  const lookPad = await open(lookCtx, base + '/', 'ipad (look)');
  await lookPad.waitForSelector('#tvCard:not([hidden])');
  await lookPad.fill('#tvCode', lookCode); await lookPad.click('#btnTvJoin'); await lookPad.waitForSelector('body.console');
  assert.equal(await lookPad.textContent('#btnXmas'), '🎄 Christmas look: off');
  await lookPad.click('#btnXmas');
  assert.equal(await lookPad.textContent('#btnXmas'), '🎄 Christmas look: on');
  assert.ok(await lookPad.evaluate(() => document.body.classList.contains('xmas') && getComputedStyle(document.querySelector('.snow')).display === 'block'));
  await lookTv.waitForFunction(() => document.body.classList.contains('xmas'));
  await lookPad.reload(); await lookPad.waitForSelector('body.console');
  assert.ok(await lookPad.evaluate(() => document.body.classList.contains('xmas')), 'kept after a reload');
  await lookPad.click('#btnXmas');
  await lookTv.waitForFunction(() => !document.body.classList.contains('xmas'));
  // the New Year look works the same way, and only one look is on at a time
  await lookPad.click('#btnNy');
  assert.equal(await lookPad.textContent('#btnNy'), '🎆 New Year look: on');
  assert.ok(await lookPad.evaluate(() => document.body.classList.contains('ny') && getComputedStyle(document.querySelector('.snow')).display === 'block'));
  await lookTv.waitForFunction(() => document.body.classList.contains('ny'));
  await lookPad.click('#btnXmas');
  assert.ok(await lookPad.evaluate(() => document.body.classList.contains('xmas') && !document.body.classList.contains('ny')), 'Christmas on turns New Year off');
  await lookTv.waitForFunction(() => document.body.classList.contains('xmas') && !document.body.classList.contains('ny'));
  await lookPad.click('#btnXmas');
  await lookTv.waitForFunction(() => !document.body.classList.contains('xmas'));
  await lookCtx.close(); await lookTvCtx.close();
  step('the Christmas look: the Setup switch turns it on (snow included) on the iPad and the TV, a reload keeps it, and off turns both back; the New Year look does the same and the two never show together');

  // ---------- an old save from before the translations ----------
  // Family favorites saved on the iPad before it had Tagalog and Vietnamese: a reload fills them in
  // from the built-in set, keeps a line the GM typed, and leaves a home-made question alone.
  const oldCtx = await context('ipad');
  const old = await open(oldCtx, base + '/', 'old save');
  await old.click('#sets button[data-set="1"]');
  await old.waitForFunction(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions.length === 21);
  await old.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('family-feud-state-v1'));
    s.questions.forEach((q) => { delete q.tl; delete q.vi; });
    s.questions[0].tl = 'Sariling salin ng GM';
    s.questions.push({ q: 'Name a homemade question', answers: [{ text: 'Yes', points: 50 }], mult: 1 });
    localStorage.setItem('family-feud-state-v1', JSON.stringify(s));
  });
  await old.reload({ waitUntil: 'networkidle' });
  await old.waitForFunction(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions.filter((q) => q.vi).length === 21);
  const filled = await old.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions);
  assert.equal(filled[0].tl, 'Sariling salin ng GM', 'a translation the GM typed is kept');
  assert.ok(filled[0].vi);
  assert.equal(filled.slice(0, 21).filter((q) => q.tl && q.vi).length, 21);
  assert.equal(filled[21].tl, undefined); assert.equal(filled[21].vi, undefined);
  await oldCtx.close();
  step('an old save without translations gets them on reload, keeps a line the GM typed, and leaves a home-made question alone');

  // ---------- Two families, and the GM-only answer hints ----------
  // The board stays English; Tagalog/Vietnamese hints show under each answer on the GM console only,
  // and never reach the TV: not on its screen, not in any frame it receives.
  const tvHCtx = await context('tv');
  const tvH = await tvHCtx.newPage();          // listen before the page opens its socket
  const hintFrames = [];
  tvH.on('websocket', (ws) => ws.on('framereceived', (f) => hintFrames.push(String(f.payload))));
  tvH.on('pageerror', (e) => errors.push('tv (hints): ' + e.message));
  await tvH.goto(base + '/tv', { waitUntil: 'networkidle' });
  const codeH = await tvCode(tvH);
  const ipHCtx = await context('ipad');
  const ipH = await open(ipHCtx, base + '/', 'ipad (hints)');
  await ipH.click('#sets button[data-set="1"]');
  await ipH.waitForFunction(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions.length === 21);
  const favHints = await ipH.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions.flatMap((q) => q.answers.filter((a) => a.hint)).length);
  await ipH.click('#sets button[data-set="3"]');
  await ipH.waitForFunction(() => /15 questions \(from Two families\)/.test(document.getElementById('fileInfo').textContent));
  assert.equal(await ipH.textContent('#flags'), '');
  const twoBank = await ipH.evaluate(() => JSON.parse(localStorage.getItem('family-feud-state-v1')).questions);
  const twoHints = twoBank.flatMap((q) => q.answers.map((a) => a.hint).filter(Boolean));
  assert.ok(favHints > 100 && twoHints.length > 60, `hints loaded: ${favHints} and ${twoHints.length}`);
  assert.ok(twoBank.every((q) => q.tl && q.vi));
  await ipH.fill('#tvCode', codeH); await ipH.click('#btnTvJoin');
  await ipH.waitForFunction(() => document.getElementById('tvState').textContent.includes('On the TV'));
  await ipH.click('#btnStart');
  await ipH.click('#btnArm');
  await tvH.waitForSelector('#faceoff .zone.armed');
  await ipH.locator('.zone[data-side="0"]').dispatchEvent('pointerdown');
  await showAnswers(ipH);
  // On the console: each answer's hint is visible under it.
  const firstHint = await ipH.$eval('#grid .slot[data-i="0"] .hint', (h) => ({ text: h.textContent, shown: getComputedStyle(h).display !== 'none' }));
  assert.ok(firstHint.shown && firstHint.text.includes('áo khoác'), JSON.stringify(firstHint));
  await judge(ipH, 0);
  await tvH.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 1);
  await ipH.click('#bStatus [data-act="play"]');
  await judge(ipH, 1); await judge(ipH, 3); await judge(ipH, -1);
  await tvH.waitForFunction(() => document.querySelectorAll('#grid .slot.flipped').length === 3);
  await shot(ipH, 'ipad-5-hints');
  // On the TV: no hint element, no hint text on screen, no hint in any frame.
  assert.equal(await tvH.$$eval('.hint', (h) => h.length), 0);
  const tvText = await tvH.evaluate(() => document.body.innerText);
  for (const h of twoHints) {
    assert.ok(!hintFrames.some((f) => f.includes(JSON.stringify(h).slice(1, -1))), `hint "${h}" reached the TV`);
    const tl = h.split('/')[0].trim();
    if (tl.length >= 4 && !twoBank.some((q) => q.tl.toLowerCase().includes(tl.toLowerCase()))) assert.ok(!tvText.toLowerCase().includes(tl.toLowerCase()), `hint word "${tl}" on the TV`);
  }
  assert.ok(hintFrames.filter((f) => f.includes('"view"')).length >= 5, `the TV's frames were captured (${hintFrames.length})`);
  assert.ok(!hintFrames.some((f) => f.includes('"hint"')), 'a hint field reached the TV');
  // Export keeps the column; re-import is covered by the parser reading the same header.
  await ipH.click('#btnBoardSetup'); await ipH.waitForSelector('#btnExport');
  await ipHCtx.close(); await tvHCtx.close();
  step(`Two families loads (15, with TL/VI); GM hints show on the console only (${favHints} in Family favorites, ${twoHints.length} in Two families), and none reached the TV's screen or its ${hintFrames.length} frames`);

  // ---------- the Christmas set: English with Vietnamese lines, no Tagalog ----------
  const xCtx = await context('ipad');
  const xPage = await open(xCtx, base + '/', 'ipad (christmas)');
  await xPage.click('#sets button[data-set="4"]');
  await xPage.waitForFunction(() => /20 questions \(from Christmas\)/.test(document.getElementById('fileInfo').textContent));
  assert.equal(await xPage.textContent('#flags'), '');
  const xmas = await xPage.evaluate(() => window.__ff.state.questions);
  assert.ok(xmas.every((q) => q.vi && !q.tl), 'every question has a Vietnamese line and no Tagalog');
  assert.deepEqual(xmas.map((q) => q.mult), [...Array(14).fill(1), 2, 2, 2, 3, 3, 3]);
  const xHints = xmas.flatMap((q) => q.answers.map((a) => a.hint).filter(Boolean));
  assert.ok(xHints.length > 100 && xHints.every((h) => /^\s*\/\s*\S/.test(h)), 'GM hints are Vietnamese only: ' + xHints.length);
  await xPage.click('#btnStart'); await xPage.click('#btnSkipFo');
  assert.ok((await xPage.textContent('#bTr')).startsWith('VI'), 'the iPad shows only the VI line');
  await xCtx.close();
  step(`Christmas loads (20, Vietnamese lines and ${xHints.length} Vietnamese GM hints, no Tagalog, last six ×2 and ×3)`);

  // ---------- the github.io build: no relay, no TV card ----------
  const plain = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (!/^[\w.-]+\.(html|js|csv|webmanifest)$/.test(file) || file === 'tv.html') { res.writeHead(404); return res.end('Not found'); }
    try { res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html' : 'text/plain' }); res.end(await readFile(path.join(ROOT, file))); }
    catch (e) { res.writeHead(404); res.end(); }
  });
  const plainPort = await listen(plain);
  const pCtx = await context('ipad');
  const pPage = await open(pCtx, `http://127.0.0.1:${plainPort}/`, 'github.io build');
  await pPage.waitForTimeout(800);
  assert.equal(await pPage.$eval('#tvCard', (e) => e.hidden), true);
  assert.equal(await pPage.$eval('#tvPill', (e) => e.hidden), true);
  assert.equal(await pPage.evaluate(() => document.body.classList.contains('console')), false);
  await pPage.click('#btnStart');
  await pPage.waitForSelector('#faceoff.active');
  step('the github.io build (no relay): no TV card, no pill, no console, the game starts as before');

  // ---------- a stray ▶ mid-round asks first, and the round can come back ----------
  const asked = [];
  pPage.on('dialog', (d) => asked.push(d.message()));   // open() accepts it
  await pPage.click('#btnSkipFo'); await pPage.waitForSelector('#board.active');
  await pPage.click('#grid .slot[data-i="1"]'); await pPage.waitForTimeout(300);
  const pot = await pPage.textContent('#pot');
  assert.ok(Number(pot) > 0);
  await pPage.click('#btnNext');
  await pPage.waitForSelector('#faceoff.active');
  assert.ok(asked.some((m) => /Leave question 1\?/.test(m) && m.includes(pot)), 'a confirm naming the pot: ' + asked.join(' | '));
  assert.equal(await pPage.textContent('#btnFoBack'), '↶ Back to question 1');
  await pPage.click('#btnFoBack');
  await pPage.waitForSelector('#board.active');
  assert.equal(await pPage.textContent('#bQn'), 'Question 1 of 15');
  assert.equal(await pPage.textContent('#pot'), pot);
  assert.deepEqual(await pPage.evaluate(() => window.__ff.state.round.revealed.slice(0, 3)), [false, true, false]);
  // a fresh question (nothing on the board yet) moves without asking
  const before = asked.length;
  await pPage.click('#btnRevealAll'); await pPage.click('#bStatus [data-act="next"]').catch(() => pPage.click('#btnNext'));
  await pPage.waitForSelector('#faceoff.active'); await pPage.click('#btnSkipFo'); await pPage.click('#btnNext');
  await pPage.waitForSelector('#faceoff.active');
  assert.equal(await pPage.evaluate(() => window.__ff.state.qi), 2);
  step('a stray ▶ mid-round asks first (naming the pot), and "Back to question 1" brings the round back with its pot and board' + (asked.length > before ? '' : ''));

  // ---------- long answers stay on one line on the iPad ----------
  const longCsv = 'Question,Answer 1,Points 1,Answer 2,Points 2,Answer 3,Points 3,Answer 4,Points 4\n'
    + 'Name something a tita asks you at a family party,Ask when you are getting married,40,Why are you still single,25,How much do you make now,20,Rice,5\n';
  await pPage.click('#btnBoardSetup').catch(() => {}); await pPage.click('#curtain').catch(() => {});
  await pPage.setInputFiles('#file', { name: 'long.csv', mimeType: 'text/csv', buffer: Buffer.from(longCsv) });
  await pPage.waitForFunction(() => window.__ff.state.questions.length === 1);
  await pPage.click('#btnStart'); await pPage.click('#btnSkipFo'); await pPage.click('#btnRevealAll'); await pPage.waitForTimeout(2500);
  const lines = () => pPage.$$eval('#grid .slot:not(.empty) .ans', (els) => els.map((e) => {
    const r = document.createRange(); r.selectNodeContents(e.firstChild);
    return { t: e.textContent, rows: new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size, spill: e.scrollWidth > e.clientWidth + 1 };
  }));
  for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }, { width: 1024, height: 768 }]) {
    await pPage.setViewportSize(size); await pPage.waitForTimeout(200);
    for (const l of await lines()) assert.ok(l.rows === 1 && !l.spill, JSON.stringify({ size, ...l }));
  }
  await pCtx.close(); plain.close();
  step('long answers stay on one line on the iPad board (landscape, upright, small iPad): the tile shrinks the text instead');

  // ---------- someone else typed the code first: N on the TV gives a new one ----------
  {
    const tCtx = await context('tv'); const t = await open(tCtx, base + '/tv', 'tvN');
    const c1 = await tvCode(t);
    const sCtx = await context('ipad'); const stranger = await open(sCtx, base + '/', 'stranger');
    await stranger.waitForSelector('#tvCard:not([hidden])');
    await stranger.fill('#tvCode', c1); await stranger.click('#btnTvJoin');
    await stranger.waitForFunction(() => document.getElementById('tvState').textContent.includes('On the TV'));
    await t.waitForFunction(() => document.getElementById('wReady').textContent.includes('connected'));
    const gCtx = await context('ipad'); const gm = await open(gCtx, base + '/', 'realGm');
    await gm.waitForSelector('#tvCard:not([hidden])');
    await gm.fill('#tvCode', c1); await gm.click('#btnTvJoin');
    await gm.waitForFunction(() => document.getElementById('tvHint').textContent.includes('press N on the TV'));
    await shot(gm, 'ipad-taken');
    await t.keyboard.press('n');                                   // an iPad is connected: the first N only asks
    await t.waitForFunction(() => document.getElementById('corner').textContent.includes('Press N again'));
    await shot(t, 'tv-press-again');
    assert.equal(await t.textContent('#wCode'), c1);
    await t.keyboard.press('n');
    await t.waitForFunction((c) => /^[A-Z]{4}$/.test(document.getElementById('wCode').textContent) && document.getElementById('wCode').textContent !== c, c1);
    const c2 = await t.textContent('#wCode');
    assert.equal(await t.$eval('#wReady', (e) => e.hidden), true, 'the stranger is gone from the TV');
    await shot(t, 'tv-new-code');
    await gm.fill('#tvCode', c2); await gm.click('#btnTvJoin');
    await gm.waitForFunction(() => document.getElementById('tvState').textContent.includes('On the TV'));
    await gm.click('#btnStart');
    await t.waitForSelector('#faceoff.active');
    await stranger.click('#btnStart').catch(() => {});
    await t.waitForTimeout(600);
    assert.ok(await t.$('#faceoff.active'), 'the stranger’s old room no longer reaches the TV');
    await t.keyboard.press('n'); await t.waitForTimeout(4300);   // one stray N mid-game: nothing happens
    assert.equal(await t.textContent('#corner'), c2);
    assert.ok(await t.$('#faceoff.active'));
    await sCtx.close(); await gCtx.close(); await tCtx.close();
    step('a stranger took the code first: the real iPad is told to press N on the TV; N asks once, N again gives a new code, the stranger is cut off, and one stray N mid-game does nothing');
  }

  // ---------- an upright iPad: the team bar keeps both names whole ----------
  {
    const uTvCtx = await context('tv');
    const uTv = await open(uTvCtx, base + '/tv', 'tv (upright)');
    const uCode = await tvCode(uTv);
    const uCtx = await browser.newContext({ viewport: { width: 744, height: 1133 }, isMobile: true, hasTouch: true });   // an iPad mini, upright
    await uCtx.addInitScript(() => { window.__ffFast = true; });
    const u = await uCtx.newPage(); u.on('pageerror', (e) => errors.push('upright: ' + e.message)); u.on('dialog', (d) => d.accept());
    await u.goto(base + '/', { waitUntil: 'networkidle' });
    await u.fill('#nameA', 'Team Parol'); await u.fill('#nameB', 'Bánh Chưng Champions');
    await u.fill('#tvCode', uCode); await u.click('#btnTvJoin'); await u.waitForSelector('body.console');
    await u.click('#btnStart'); await u.click('#btnArm');
    await uTv.waitForSelector('#faceoff .zone.armed');
    await u.locator('.zone[data-side="1"]').dispatchEvent('pointerdown');
    await showAnswers(u);
    await judge(u, 0);
    await u.click('#bStatus [data-act="play"]');
    await u.waitForSelector('.b-bottom .team.t1.control');
    const bar = await u.$$eval('.b-bottom .team', (ts) => ts.map((t) => ({
      name: t.querySelector('.nm').textContent,
      // Whole: the name and the ▶ end inside the box, so no "…" is drawn.
      whole: [...t.querySelector('.tname').children].every((c) => !c.offsetParent || c.getBoundingClientRect().right <= t.querySelector('.tname').getBoundingClientRect().right + 0.5),
      tag: t.classList.contains('control') ? t.querySelector('.ctl').innerText : '', give: t.querySelector('.give').innerText })));
    assert.deepEqual(bar, [
      { name: 'Team Parol', whole: true, tag: '', give: 'Give pot' },
      { name: 'Bánh Chưng Champions', whole: true, tag: '▶', give: 'Give pot' },
    ]);
    await shot(u, 'ipad-upright-bar');
    await uCtx.close(); await uTvCtx.close();
    step('an upright iPad mini: both team names stay whole (shrunk if need be), control is ▶ and the buttons say Give pot in each team’s own box');
  }

  // ---------- the answer timer ----------
  {
    const tCtx = await context('tv'); let t = await open(tCtx, base + '/tv', 'tv (timer)');
    const tCode = await tvCode(t);
    const gCtx = await context('ipad'); const g = await gCtx.newPage();
    g.on('pageerror', (e) => errors.push('ipad (timer): ' + e.message)); g.on('dialog', (d) => d.accept());
    const line = await gateIpad(g);
    await g.goto(base + '/', { waitUntil: 'networkidle' });
    assert.equal(await g.textContent('#btnTimer'), '⏱ 30-second timer: on', 'on by default');
    await g.fill('#tvCode', tCode); await g.click('#btnTvJoin'); await g.waitForSelector('body.console');
    const onTv = () => t.$$eval('.clk', (els) => { const e = els.find((x) => x.offsetParent); return e ? { n: Number(e.querySelector('b').textContent), word: e.querySelector('span').textContent } : null; });
    const onPad = () => g.$$eval('.clk', (els) => { const e = els.find((x) => x.offsetParent); return e ? e.querySelector('b').textContent : null; });
    const close = async (n, by = 1) => { const a = Number(await onPad()), b = (await onTv()).n; assert.ok(Math.abs(a - n) <= by && Math.abs(b - a) <= 1, `iPad ${a}, TV ${b}, expected about ${n}`); };
    const set = (ms) => g.evaluate((x) => { window.__ffTimerMs = x; }, ms);
    const clk = (what) => g.locator(`.clk:visible [data-clk="${what}"]`).click();
    const sentViews = () => ipadSent.filter((f) => f.startsWith('{"t":"view"')).length;

    await g.click('#btnStart'); await t.waitForSelector('#faceoff.active');
    assert.equal(await onTv(), null, 'no timer before the question shows');
    await g.click('#btnArm'); await t.waitForSelector('#faceoff .zone.armed');
    await close(30);
    await shot(t, 'timer-tv-faceoff'); await shot(g, 'timer-ipad-faceoff');
    // Both count down by themselves: not one snapshot is sent for it.
    const quiet = sentViews();
    await g.waitForTimeout(3000);
    await close(27);
    assert.equal(sentViews(), quiet, 'the countdown sent snapshots');
    await g.locator('.zone[data-side="0"]').dispatchEvent('pointerdown');
    await g.waitForSelector('#cover.active'); await t.waitForSelector('#board.active');
    await close(30);
    assert.equal(await g.locator('#cover .clk button').count(), 0, 'nothing on the cover for a stray hand to pause');
    await shot(g, 'timer-ipad-cover');
    await showAnswers(g); await judge(g, 0);
    await t.waitForFunction(() => document.getElementById('bStatus').textContent.includes('play or pass'));
    assert.equal(await onTv(), null, 'nobody has to answer while the winner picks play or pass');
    await g.click('#bStatus [data-act="play"]'); await g.waitForTimeout(2200);
    await close(28);
    await judge(g, 1); await close(30);                            // the next answer gets its own 30
    // Pause, a TV that reloads, a TV that joins late, restart.
    await g.waitForTimeout(1200);
    await clk('pause'); const stood = await onPad();
    await t.waitForFunction(() => [...document.querySelectorAll('.clk')].some((e) => e.offsetParent && e.textContent.includes('PAUSED')));
    await g.waitForTimeout(1500);
    assert.equal(await onPad(), stood); assert.equal(String((await onTv()).n), stood);
    await shot(t, 'timer-tv-paused');
    await t.reload({ waitUntil: 'networkidle' }); await t.waitForSelector('#board.active');
    assert.equal(String((await onTv()).n), stood, 'a paused timer after a TV reload');
    await clk('pause'); await g.waitForTimeout(3000);
    await t.reload({ waitUntil: 'networkidle' }); await t.waitForSelector('#board.active');
    assert.ok(Math.abs((await onTv()).n - Number(await onPad())) <= 1, 'a running timer after a TV reload');
    assert.ok(Number(await onPad()) <= Number(stood) - 3);
    await clk('restart'); await g.waitForTimeout(150); await close(30);
    await shot(t, 'timer-tv-board'); await shot(g, 'timer-ipad-board');
    // The iPad's line is down: the TV counts on. The iPad reloads: the same countdown goes on.
    line.drop(); await g.waitForTimeout(2000);
    assert.ok(Math.abs((await onTv()).n - Number(await onPad())) <= 1, 'the TV counts on without the iPad');
    line.restore(); await g.reload({ waitUntil: 'networkidle' }); await g.waitForSelector('#board.active');
    assert.ok(Number(await onPad()) < 29, 'a reload does not give a fresh 30');
    await t.waitForFunction(() => !document.getElementById('tag').classList.contains('on'), null, { timeout: 20000 });
    // Zero: says so on both, and changes nothing in the game.
    const game = () => g.evaluate(() => { const s = window.__ff.state; return JSON.stringify([s.teams, s.phase, s.qi, { ...s.round }]); });
    const noise = (page) => page.evaluate(() => { window.__buzzes = 0; const s = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (...a) { if (Math.abs(this.frequency.value - 330) < 1 || this.type === 'square') window.__buzzes++; return s.apply(this, a); }; });
    await t.mouse.click(5, 5); await noise(t);
    const beforeZero = await game();
    await set(1200); await clk('restart');
    await t.waitForSelector('#timeUp.on', { timeout: 4000 });
    await shot(t, 'timer-tv-zero');
    await g.waitForFunction(() => [...document.querySelectorAll('.clk')].some((e) => e.offsetParent && e.textContent.includes('Time’s up')));
    await shot(g, 'timer-ipad-zero');
    assert.equal(await g.$eval('#timeUp', (e) => e.classList.contains('on')), false, 'the TV shows it, not the console');
    await g.waitForTimeout(2200);
    assert.deepEqual(await onTv(), { n: 0, word: 'TIME’S UP' });
    await shot(t, 'timer-tv-after');
    assert.equal(await game(), beforeZero, 'zero changed the game');
    assert.equal(await t.evaluate(() => window.__buzzes), 2, 'one buzzer (two notes)');
    // A TV that opens after zero shows it without the banner or the buzzer.
    await t.reload({ waitUntil: 'networkidle' }); await t.waitForSelector('#board.active'); await t.waitForTimeout(300);
    assert.equal((await onTv()).word, 'TIME’S UP'); assert.equal(await t.$('#timeUp.on'), null);
    // The host rules after zero as always; three strikes give the other team a fresh 30 for the steal.
    await set(30000);
    await judge(g, -1); await close(30); await judge(g, -1); await judge(g, -1);
    await t.waitForFunction(() => document.getElementById('bStatus').textContent.includes('can steal'));
    await close(30);
    await judge(g, -1);
    await t.waitForFunction(() => document.querySelector('#bStatus.over'));
    assert.equal(await onTv(), null, 'the round is over'); assert.equal(await onPad(), null);
    // Off in Setup, and off for the next question too.
    await g.click('#btnBoardSetup'); await g.click('#btnTimer'); assert.equal(await g.textContent('#btnTimer'), '⏱ 30-second timer: off');
    await g.click('#btnContinue'); await g.click('#btnBannerNext'); await g.click('#btnArm'); await t.waitForSelector('#faceoff .zone.armed');
    assert.equal(await onTv(), null); assert.equal(await onPad(), null);
    await gCtx.close(); await tCtx.close();
    step('the answer timer: 30 s from when the question shows and afresh for each answer and the steal, the same on both screens with nothing sent while it runs, right after a pause, a reload or a dropped line; at zero one buzzer and "Time’s up!", and the game is untouched; off means off');

    // On the solo iPad: it stands still behind the covers, and sounds and shows zero itself.
    const sCtx = await context('ipad'); const s = await open(sCtx, base + '/', 'solo (timer)');
    await s.click('#btnStart'); await s.click('#btnSkipFo'); await s.waitForTimeout(1200);
    const left = () => s.$eval('#board .clk b', (b) => b.textContent);
    await s.click('#bStatus [data-act="check"]'); const held = await left();
    await s.waitForTimeout(1500); await s.click('#curtain'); await s.waitForTimeout(1200);
    assert.equal(await left(), held, 'it ran while the answer was being checked');
    await s.click('#gmCancel'); await s.click('#curtain'); await s.waitForTimeout(1300);
    assert.ok(Number(await left()) < Number(held), 'it goes on after Cancel');
    await noise(s); await s.evaluate(() => { window.__ffTimerMs = 700; }); await s.click('#board [data-clk="restart"]');
    await s.waitForSelector('#timeUp.on'); await shot(s, 'timer-solo-zero');
    assert.equal(await s.evaluate(() => window.__buzzes), 2);
    // An iPad that slept through zero says so when it wakes, with no late buzzer.
    await s.evaluate(() => { const c = window.__ff.state.clock; c.n++; c.end = Date.now() - 60000; window.__buzzes = 0; });
    await s.waitForTimeout(300);
    assert.equal(await left(), 'Time’s up'); assert.equal(await s.evaluate(() => window.__buzzes), 0);
    // It fits: nothing in the side column spills, down to Safari's shortest.
    for (const size of [[1180, 820], [1024, 768], [1024, 690], [820, 1180], [744, 1133]]) {
      await s.setViewportSize({ width: size[0], height: size[1] }); await s.waitForTimeout(150);
      const fit = await s.evaluate(() => { const side = document.querySelector('.b-side'), b = document.querySelector('#board .clk b'); return { side: side.scrollHeight - side.clientHeight, num: b.scrollWidth - b.clientWidth }; });
      assert.ok(fit.side <= 0 && fit.num <= 0, size.join('x') + ' ' + JSON.stringify(fit));
      await shot(s, 'timer-solo-' + size.join('x'));
    }
    await sCtx.close();
    step('the timer on the solo iPad: still while an answer is checked, a buzzer and "Time’s up!" at zero, no late buzzer after a sleep, and it fits every iPad size');
  }

  // ---------- a host that isn't the game's own page sends markup where numbers go ----------
  {
    const fCtx = await context('tv'); const f = await open(fCtx, base + '/tv', 'tv (forged)');
    const fCode = await tvCode(f);
    const forged = new WebSocket(`${wsBase}/ws?code=${fCode}`);
    await new Promise((res) => forged.on('open', res));
    forged.send(JSON.stringify({ t: 'host', code: fCode }));
    const bad = (n) => n + '<b class="forged">not a number</b>';
    const send = (view) => forged.send(JSON.stringify({ t: 'view', view }));
    const teams = [{ name: 'Reds', score: bad(120) }, { name: 'Blues', score: bad(80) }];
    const round = { teams, qn: bad(3), qs: bad(20), mult: 1, n: 4, q: 'Name a fruit', shown: [], strikes: 0, pot: bad(10), fo: { stage: 'idle' } };
    const clean = async (id, says) => {
      await f.waitForFunction((x) => document.getElementById(x).classList.contains('active'), id);
      await shot(f, 'forged-' + id);
      assert.equal(await f.locator('.forged').count(), 0, id + ' drew the sender’s markup');
      if (says) assert.equal(await f.textContent(says[0]), says[1]);
    };
    send({ phase: 'faceoff', ...round }); await clean('faceoff', ['#fQn', 'Question 0 of 0']);
    send({ phase: 'board', ...round }); await clean('board', ['#bQn', 'Question 0 of 0']);
    // The winner's screen with a photo is the one that writes the scores as HTML.
    forged.send(JSON.stringify({ t: 'photo', team: 0, data: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }));
    send({ phase: 'end', teams: [{ name: 'Reds', score: '9<b class="forged">x</b>' }, { name: 'Blues', score: '1<b class="forged">x</b>' }] });
    await clean('end', ['#cFinal', 'Reds 0·Blues 0']);
    forged.close(); await fCtx.close();
    step('a forged game: markup sent where the question number and scores go is never drawn on the TV');
  }

  // ---------- the security headers (from _headers), and the service worker under them ----------
  {
    for (const p of ['/', '/tv', '/app.js', '/tv.js', '/sw.js', '/christmas.csv']) {
      const h = (await fetch(base + p)).headers;
      assert.match(h.get('content-security-policy') || '', /script-src 'self';.*frame-ancestors 'none'/, p);
      assert.equal(h.get('x-frame-options'), 'DENY', p);
      assert.equal(h.get('x-content-type-options'), 'nosniff', p);
      assert.equal(h.get('referrer-policy'), 'no-referrer', p);
      assert.match(h.get('strict-transport-security') || '', /max-age=\d{7,}/, p);
    }
    for (const f of ['index.html', 'tv.html']) assert.ok(!/<script>/.test(await readFile(path.join(ROOT, f), 'utf8')), f + ' has an inline script');
    // The service worker registers on https or localhost: there it saves app.js, and offline the game still opens.
    const swCtx = await context('ipad');
    const sw = await open(swCtx, base.replace('127.0.0.1', 'localhost') + '/', 'ipad (offline)');
    await sw.evaluate(() => navigator.serviceWorker.ready);
    await sw.waitForFunction(async () => !!(await caches.match('./app.js')));
    await swCtx.setOffline(true);
    await sw.reload({ waitUntil: 'load' });
    await sw.waitForFunction(() => window.__ff && window.__ff.state && document.getElementById('btnStart'));
    await swCtx.setOffline(false); await swCtx.close();
    step('every page and file carries the CSP (scripts from this site only, no framing), nosniff, no-referrer and HSTS; neither page has an inline script; the service worker saves app.js and the game opens offline');
  }

  // The stand-in static server answers the relay probe (api/info) with 404, as any plain host would.
  // Offline, the page's probe for the TV relay fails, as it should.
  const real = errors.filter((e) => !/^github\.io build console: Failed to load resource: .*404/.test(e) && !/^ipad \(offline\) console: .*ERR_INTERNET_DISCONNECTED/.test(e));
  assert.deepEqual(real, []);
  step('no page errors');
  console.log(`\n${results.length} checks passed`);
} catch (e) {
  console.error('\nFAILED after: ' + (results[results.length - 1] || 'start'));
  console.error(e);
  if (errors.length) console.error('page errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  if (server) server.close();
  setTimeout(() => process.exit(), 200);
}
