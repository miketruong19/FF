(function () {
'use strict';
// The TV only shows what the iPad sends: it never knows an answer before it's revealed.
// It makes a room, shows the code, and redraws from each snapshot. Sounds and flips play
// for changes between two snapshots it saw in a row, so a reconnect never replays them.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A number on its way into HTML: whatever drives the room can send anything where one belongs.
const num = (n) => Number(n) || 0;
const MAX = 8;
let code = null, ws = null, live = false, hostOnline = false, view = null, prev = null, tries = 0, heardAt = 0, everHost = false;
let builtFor = null;
const photos = [null, null];

// ---------- sound (a click on the TV unlocks it) ----------
const Sound = (() => {
  let ac = null;
  const ctx = () => { try { if (!ac) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ac = new C(); } if (ac.state === 'suspended') ac.resume(); return ac; } catch (e) { return null; } };
  function tone(c, o) {
    const t0 = c.currentTime + (o.t || 0), d = o.d || .3, v = o.v || .2, osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(o.f, t0);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + .005);
    if (o.hold) g.gain.setValueAtTime(v, t0 + d - .06);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    osc.connect(g); g.connect(c.destination); osc.start(t0); osc.stop(t0 + d + .05);
  }
  function hit(c, t, d, v) {
    const len = Math.max(1, Math.floor(c.sampleRate * d)), buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t0 = c.currentTime + t;
    f.type = 'highpass'; f.frequency.value = 1200; src.buffer = buf;
    g.gain.setValueAtTime(v, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    src.connect(f); f.connect(g); g.connect(c.destination); src.start(t0);
  }
  const safe = (fn) => (...a) => { const c = ctx(); if (!c || c.state !== 'running') return; try { fn(c, ...a); } catch (e) {} };
  return {
    unlock() { const c = ctx(); if (c && c.resume) c.resume().then(() => { $('soundHint').hidden = true; }).catch(() => {}); },
    buzz: safe((c, t) => { const f = t === 0 ? 587 : 784; tone(c, { f, d: .4, type: 'square', v: .09, hold: true }); tone(c, { f: f * 2, d: .4, v: .05, hold: true }); }),
    ding: safe((c, top) => { const bell = (f, t) => { tone(c, { f, t, d: 1.4, v: .22 }); tone(c, { f: f * 2, t, d: .7, v: .07 }); tone(c, { f: f * 3, t, d: .35, v: .03 }); }; bell(1318.5, 0); if (top) bell(1760, .16); }),
    tick: safe((c, go) => tone(c, go ? { f: 1046, d: .35, type: 'triangle', v: .18 } : { f: 660, d: .12, type: 'triangle', v: .12 })),
    timeUp: safe((c) => { tone(c, { f: 330, d: .3, type: 'square', v: .1, hold: true }); tone(c, { f: 220, t: .32, d: .8, type: 'square', v: .1, hold: true }); }),
    strike: safe((c) => { tone(c, { f: 118, d: .9, type: 'sawtooth', v: .16, hold: true }); tone(c, { f: 124, d: .9, type: 'square', v: .08, hold: true }); }),
    roll: safe((c) => { for (let t = 0; t < 1.4; t += .045) hit(c, t, .05, .03 + .22 * (t / 1.4)); }),
    fanfare: safe((c) => { [523, 659, 784, 1047].forEach((f, i) => tone(c, { f, t: i * .12, d: i === 3 ? .7 : .22, type: 'triangle', v: .16 })); }),
    win: safe((c) => { const n = [523, 659, 784, 1047, 784, 1047, 1319]; n.forEach((f, i) => tone(c, { f, t: i * .14, d: i === n.length - 1 ? 1.2 : .25, type: 'triangle', v: .16 })); }),
  };
})();
['pointerdown', 'keydown'].forEach((e) => document.addEventListener(e, () => Sound.unlock(), true));

// ---------- the room ----------
async function newRoom() {
  try {
    const r = await fetch('/api/rooms', { method: 'POST' });
    if (r.status === 429) {
      // This network has made 20 rooms in the last hour: wait a minute rather than ask again at once.
      $('wHow').textContent = 'Too many new codes from this network. Trying again in a minute…';
      setTimeout(newRoom, 60000);
      return;
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    code = (await r.json()).code;
    history.replaceState(null, '', '/tv#' + code);
    view = prev = null; everHost = false;
    connect();
  } catch (e) {
    $('wHow').textContent = 'Can’t reach the game server. Trying again…';
    setTimeout(newRoom, 3000);
  }
}
function connect() {
  if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} }
  // The code in the address routes the socket to its room on Cloudflare; the Node relay ignores it.
  const sock = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?code=' + code);
  ws = sock; heardAt = Date.now();
  sock.onopen = () => sock.send(JSON.stringify({ t: 'tv', code }));
  sock.onmessage = (e) => { heardAt = Date.now(); let m; try { m = JSON.parse(e.data); } catch (x) { return; } onMessage(m); };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null; live = false; tag();
    tries++; setTimeout(connect, Math.min(10000, 700 * 2 ** Math.min(tries, 4)));
  };
}
// A new code: leave this room (and whoever took it) behind. With no iPad connected it's one press;
// with one connected it takes N twice within 4 s, so a stray key can't cut the iPad off.
let askedAt = 0;
function freshRoom() {
  if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
  live = hostOnline = false; code = null; view = prev = clock = null; photos[0] = photos[1] = null; askedAt = 0;
  draw(); newRoom();
}
function wantFresh() {
  if (!hostOnline || Date.now() - askedAt < 4000) { freshRoom(); return; }
  askedAt = Date.now(); tag();
  setTimeout(() => { if (askedAt && Date.now() - askedAt >= 4000) { askedAt = 0; tag(); } }, 4100);
}
$('wNew').addEventListener('click', wantFresh);
document.addEventListener('keydown', (e) => {
  if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) wantFresh();
});
function onMessage(m) {
  if (m.t === 'joined') {
    live = true; tries = 0; hostOnline = m.hostOnline; everHost = everHost || hostOnline;
    photos[0] = m.photos[0]; photos[1] = m.photos[1];
    prev = null;                 // a fresh start: draw it, don't animate it
    view = m.view; setClock(m.age); draw(); return;
  }
  if (m.t === 'error' && m.reason === 'slow') { $('wHow').textContent = 'Too many wrong codes from this network. Trying again…'; return; }
  if (m.t === 'error' && m.reason === 'nocode') { if (ws) { ws.onclose = null; ws.close(); ws = null; } newRoom(); return; }
  if (m.t === 'host') { hostOnline = m.online; everHost = everHost || m.online; draw(); return; }
  if (m.t === 'photo') { photos[m.team] = m.data; if (view && view.phase === 'end') draw(); else showPhotos(); return; }
  if (m.t === 'view') { prev = view; view = m.view; setClock(0); draw(); }
}
setInterval(() => {
  if (!ws || ws.readyState !== 1) return;
  if (Date.now() - heardAt > 25000) { ws.close(); return; }
  ws.send('{"t":"ping"}');
}, 10000);

// ---------- the answer timer ----------
// The iPad says how long is left when a countdown starts, stops or restarts; this screen counts by
// itself in between. A TV that joins late gets the last snapshot with its age, and takes that off.
let clock = null, buzzedClock = null, timeUpTimer = null;
function setClock(age) {
  const t = view && view.timer;
  clock = t ? { n: num(t.n), paused: !!t.paused, run: !!t.run, left: num(t.left), at: Date.now() - (t.run ? num(age) : 0) } : null;
  if (age) buzzedClock = clock && clockLeft() <= 0 ? clock.n : buzzedClock;   // ran out before this TV was here
}
const clockLeft = () => clock.left - (clock.run ? Date.now() - clock.at : 0);
function paintClock() {
  const left = clock ? clockLeft() : 0, up = !!clock && left <= 0;
  document.querySelectorAll('.clk').forEach((el) => {
    el.hidden = !clock;
    if (!clock) return;
    el.classList.toggle('low', !up && left <= 5000); el.classList.toggle('up', up); el.classList.toggle('still', clock.paused);
    const n = up ? '0' : String(Math.ceil(left / 1000)), b = el.querySelector('b'), s = el.querySelector('span');
    if (b.textContent !== n) b.textContent = n;
    const word = up ? 'TIME’S UP' : clock.paused ? 'PAUSED' : 'SECONDS';
    if (s.textContent !== word) s.textContent = word;
  });
  const f = $('timeUp');
  if (!up) { f.classList.remove('on'); return; }
  if (!clock.run || buzzedClock === clock.n) return;
  buzzedClock = clock.n;
  if (left < -1500) return;
  Sound.timeUp();
  f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  clearTimeout(timeUpTimer); timeUpTimer = setTimeout(() => f.classList.remove('on'), 1800);
}
setInterval(paintClock, 100);

// ---------- drawing ----------
const tname = (t) => (view && view.teams && view.teams[t] && view.teams[t].name) || (t ? 'Team B' : 'Team A');
// The question in Tagalog and Vietnamese, under the English, once it shows. Answers stay English.
function trLines(v) {
  return (v.tl ? '<div><b>TAGALOG</b><span class="fit">' + esc(v.tl) + '</span></div>' : '') + (v.vi ? '<div><b>TIẾNG VIỆT</b><span class="fit">' + esc(v.vi) + '</span></div>' : '');
}
function setTr(id, v) {
  const el = $(id), html = v.q == null ? '' : trLines(v);
  if (el.innerHTML !== html) el.innerHTML = html;
  el.parentElement.classList.toggle('has-tr', !!html);
}
function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
function showPhotos() {
  document.querySelectorAll('img[data-photo]').forEach((img) => {
    const p = photos[Number(img.dataset.photo)];
    img.hidden = !p; if (p) { if (img.getAttribute('src') !== p) img.src = p; } else img.removeAttribute('src');
  });
  document.body.classList.toggle('nopf', !photos[0] && !photos[1]);
}
// Fits text to its box: the largest size (in vh) between max and min at which every element
// in the group fits on `lines` lines without spilling sideways; below min it wraps instead.
// A group (both team names, both translations) gets one size, so the two sides match.
function fitText(els, max, min, lines, inBox) {
  els = els.filter((e) => e && e.offsetParent && e.textContent);
  if (!els.length) return;
  const vh = innerHeight / 100;
  const set = (s) => { for (const e of els) e.style.fontSize = s * vh + 'px'; };
  const fits = (e) => {
    if (e.scrollWidth > e.clientWidth + 1) return false;
    if (inBox) {
      const cs = getComputedStyle(e), lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      return e.offsetHeight <= lh * lines + 2 && e.offsetHeight <= e.parentElement.clientHeight;
    }
    // Lines in use: the distinct rows the text's line boxes sit on.
    const r = document.createRange(); r.selectNodeContents(e);
    return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size <= lines;
  };
  set(max);
  if (els.every(fits)) return;
  let lo = min, hi = max;
  for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2; set(mid); if (els.every(fits)) lo = mid; else hi = mid; }
  set(lo);
}
const NAMES = { wait: [5, 3], faceoff: [7, 3.6], board: [4.6, 2.6], end: [5, 3] };
function fitAll() {
  const s = document.querySelector('.screen.active');
  if (!s) return;
  const all = (sel) => [...s.querySelectorAll(sel)];
  const q = s.querySelector('.q');
  if (q) fitText([q], q.parentElement.classList.contains('has-tr') ? 5.2 : 6, 3.2, 2);
  fitText(all('.tr span'), 3.1, 2.1, 1);
  if (NAMES[s.id]) fitText(all('[data-name]'), NAMES[s.id][0], NAMES[s.id][1], 1);
  fitText(all('.f-msg'), 4.5, 2.6, 1);
  const st = s.querySelector('.status');
  if (st && !st.classList.contains('survey')) fitText([st], 4.2, 2.4, 1);
  for (const a of all('.ans')) fitText([a], 5, 2.4, 2, true);
  fitText(all('#end:not(.champ) .winner'), 10, 5, 1);
  fitText(all('#end.champ .who'), 11, 5, 1);
  fitText(all('#end.champ .final'), 4.4, 2.6, 1);
}
window.addEventListener('resize', fitAll);
function tag() {
  const t = $('tag');
  const msg = !live ? 'Reconnecting…' : (everHost && !hostOnline ? 'Waiting for the iPad…' : '');
  t.textContent = msg; t.classList.toggle('on', !!msg);
  const ask = !!askedAt && Date.now() - askedAt < 4000;
  $('corner').textContent = ask ? 'Press N again for a new code' : code && view && view.phase !== 'setup' ? code : '';
  $('corner').classList.toggle('ask', ask);
}
const initials = (s) => s.split(/\s+/).filter(Boolean).slice(0, 3).map((w) => [...w][0]).join('').toUpperCase();
function names() {
  document.querySelectorAll('[data-name]').forEach((el) => { el.textContent = tname(Number(el.dataset.name)); });
  document.querySelectorAll('[data-mono]').forEach((el) => { el.textContent = initials(tname(Number(el.dataset.mono))); });
  document.querySelectorAll('[data-score]').forEach((el) => { el.textContent = view && view.teams ? view.teams[Number(el.dataset.score)].score : 0; });
}
// Every redraw refits the text to the screen it ends on.
function draw() { document.body.classList.toggle('xmas', !!(view && view.xmas)); document.body.classList.toggle('ny', !!(view && view.ny)); drawScreen(); paintClock(); fitAll(); }
function drawScreen() {
  tag(); showPhotos();
  const v = view;
  if (!v || v.phase === 'setup' || v.phase === 'end') hideBigQuestion();
  if (!v || v.phase === 'setup') {
    show('wait');
    $('wCode').textContent = code || '····';
    $('wHow').innerHTML = hostOnline
      ? 'The game master is setting up the game.'
      : 'On the iPad, open <b>' + esc(location.host) + '</b> and type this code.';
    $('wReady').hidden = !hostOnline; $('wReady').textContent = hostOnline ? 'iPad connected ✓' : '';
    $('wTeams').hidden = !(hostOnline && v);
    $('wait').classList.toggle('joined', !$('wTeams').hidden);
    names(); return;
  }
  names();
  if (v.phase === 'end') {
    show('end');
    const a = v.teams[0].score, b = v.teams[1].score;
    $('eWinner').textContent = a === b ? 'It’s a tie!' : 'Winner: ' + tname(a > b ? 0 : 1) + '!';
    document.querySelectorAll('#end .eteam').forEach((el, t) => el.classList.toggle('won', v.teams[t].score > v.teams[1 - t].score));
    // A clear winner with a photo takes the whole screen.
    const w = a === b ? null : a > b ? 0 : 1, champ = w != null && photos[w];
    $('end').classList.toggle('champ', !!champ);
    if (champ) {
      for (const sel of ['#champ .bg', '#champ .pic']) { const im = document.querySelector(sel); if (im.getAttribute('src') !== photos[w]) im.src = photos[w]; }
      $('cWho').textContent = 'Winner: ' + tname(w) + '!';
      $('cFinal').innerHTML = '<b>' + esc(tname(w)) + ' ' + num(v.teams[w].score) + '</b><span>·</span>' + esc(tname(1 - w)) + ' ' + num(v.teams[1 - w].score);
    }
    if (prev && prev.phase !== 'end') Sound.win();
    return;
  }
  const qn = 'Question ' + num(v.qn) + ' of ' + num(v.qs) + (v.mult > 1 ? '<span class="mult">' + (v.mult === 2 ? 'DOUBLE' : 'TRIPLE') + ' POINTS</span>' : '');
  if (v.phase === 'faceoff') { drawFaceoff(v, qn); return; }
  if (prev && prev.phase === 'faceoff' && prev.qn === v.qn && gifUrl(v)) showMeme(v); else if (Date.now() > memeUntil) hideBigQuestion();
  drawBoard(v, qn);
}
// The question takes the whole TV for a few seconds as it's revealed, so the room can read it;
// it steps aside early when someone buzzes. A question's Theme emoji sits on top of the card.
let bigTimer = null;
let memeUntil = 0;
const gifUrl = (v) => typeof v.gif === 'string' && /^[A-Za-z0-9]{6,40}$/.test(v.gif) ? 'https://media.giphy.com/media/' + v.gif + '/giphy.gif' : '';
function hideBigQuestion() { clearTimeout(bigTimer); memeUntil = 0; $('bigQ').classList.remove('on', 'meme'); }
// The question's GIF alone, filling the TV for a few seconds as the face-off gives way to the board.
function showMeme(v) {
  if (!gifUrl(v)) return;
  const im = $('bigGif'), gif = gifUrl(v); im.hidden = false; if (im.getAttribute('src') !== gif) im.src = gif;
  const b = $('bigQ'); b.classList.remove('on'); void b.offsetWidth; b.classList.add('on', 'meme');
  memeUntil = Date.now() + 4500; clearTimeout(bigTimer); bigTimer = setTimeout(hideBigQuestion, 4500);
}
function bigQuestion(v, qn) {
  const gif = gifUrl(v); $('bigQ').classList.remove('meme'); memeUntil = 0;
  const im = $('bigGif'); im.hidden = !gif; if (gif) { if (im.getAttribute('src') !== gif) im.src = gif; } else im.removeAttribute('src');
  $('bigIcon').textContent = gif ? '' : v.icon || ''; $('bigIcon').hidden = !!gif || !v.icon;
  $('bigQn').innerHTML = qn; $('bigText').textContent = v.q;
  const b = $('bigQ'); b.classList.remove('on'); void b.offsetWidth; b.classList.add('on');
  fitText([$('bigText')], gif ? 8.5 : 11, 4.5, gif ? 3 : 4);
  clearTimeout(bigTimer); bigTimer = setTimeout(hideBigQuestion, 6000);
}
function drawFaceoff(v, qn) {
  show('faceoff');
  $('fQn').innerHTML = qn;
  const fo = v.fo, fq = $('fQ');
  // The question stays veiled until the count ends; then it slides in as the buzzers go live.
  const wasVeiled = fq.classList.contains('veiled');
  fq.textContent = v.veiled ? (fo.stage === 'countdown' ? 'Get ready…' : 'Face-off') : v.q == null ? '(question hidden)' : v.q;
  fq.classList.toggle('veiled', !!v.veiled); fq.classList.toggle('hidden', !v.veiled && v.q == null);
  setTr('fTr', v);
  if (wasVeiled && !v.veiled) { for (const el of [fq, $('fTr')]) { el.classList.remove('reveal'); void el.offsetWidth; el.classList.add('reveal'); } if (v.q != null) bigQuestion(v, qn); }
  if (v.veiled || v.q == null || fo.stage === 'buzzed') hideBigQuestion();
  document.querySelectorAll('.zone').forEach((z, s) => {
    const big = z.querySelector('.big');
    const text = fo.stage === 'countdown' ? String(fo.cd) : fo.stage === 'armed' ? 'BUZZ!' : fo.stage === 'buzzed' && fo.winner === s ? 'FIRST!' : '';
    z.classList.toggle('count', fo.stage === 'countdown');
    if (fo.stage === 'countdown' && big.textContent !== text) { big.textContent = text; z.classList.remove('count'); void z.offsetWidth; z.classList.add('count'); }
    z.classList.toggle('armed', fo.stage === 'armed');
    z.classList.toggle('winner', fo.stage === 'buzzed' && fo.winner === s);
    big.textContent = text;
    z.querySelector('.sub').textContent = fo.stage === 'buzzed' && fo.winner === s && fo.lead > 0 ? 'by ' + fo.lead + ' ms' : '';
  });
  $('fMsg').textContent = fo.stage === 'armed' ? 'Buzz! First touch wins.' : fo.stage === 'buzzed' ? tname(fo.winner) + ' buzzed first!'
    : fo.stage === 'countdown' ? (v.veiled ? 'The question shows on 1…' : 'Buzzers go live on 1…') : 'One player from each team to the buzzers';
  if (prev && prev.phase === 'faceoff' && prev.fo) {
    if (fo.stage === 'countdown' && (prev.fo.stage !== 'countdown' || prev.fo.cd !== fo.cd)) Sound.tick(false);
    if (fo.stage === 'armed' && prev.fo.stage === 'countdown') Sound.tick(true);
  }
  if (prev && fo.stage === 'buzzed' && !(prev.phase === 'faceoff' && prev.fo && prev.fo.stage === 'buzzed')) Sound.buzz(fo.winner);
}
function buildGrid(v) {
  const g = $('grid');
  g.innerHTML = '';
  for (let i = 0; i < MAX; i++) {
    const el = document.createElement('div');
    el.className = 'slot' + (i < v.n ? '' : ' empty');
    el.innerHTML = '<div class="inner"><div class="face front"><span>' + (i + 1) + '</span></div><div class="face back"><span class="ans"></span><span class="pts"></span></div></div>';
    g.appendChild(el);
  }
  builtFor = v.qn;
}
function drawBoard(v, qn) {
  show('board');
  const g = $('grid');
  const fresh = builtFor !== v.qn;
  if (fresh) buildGrid(v);
  $('bQn').innerHTML = qn;
  $('bQ').textContent = v.q == null ? '(question hidden)' : v.q; $('bQ').classList.toggle('hidden', v.q == null);
  setTr('bTr', v);
  $('pot').textContent = v.pot;
  $('potLbl').textContent = v.mult > 1 ? 'POT ×' + v.mult : 'POT';
  document.querySelectorAll('.sbox').forEach((b, i) => b.classList.toggle('on', i < v.strikes));
  const st = $('bStatus'), stealing = v.steal && !v.steal.result;
  let cls = 'play', text = '';
  if (v.survey) { cls = 'survey'; text = '<span>Survey says…</span>'; }
  else if (!v.foDone) {
    cls = 'fo';
    const fo = v.fo;
    text = fo.stage === 'buzzed' ? '⚡ ' + esc(tname(fo.winner)) + ' buzzed first!'
      : fo.stage === 'second' ? esc(tname(1 - fo.winner)) + ', your turn!'
      : fo.stage === 'decided' ? esc(tname(v.control)) + ' won the face-off: play or pass?'
      : fo.stage === 'redo' ? 'Both missed! Face-off again.' : 'Face-off';
  } else if (stealing) { cls = 'steal'; text = esc(tname(v.steal.team)) + ' can steal! One guess.'; }
  else if (v.over) { cls = 'over'; text = esc(v.msg); }
  else if (v.strikes >= 3) text = 'Three strikes!';
  else if (v.control != null) text = (v.passed ? esc(tname(1 - v.control)) + ' passed. ' : '') + esc(tname(v.control)) + ' to play' + (v.strikes ? ' · strike ' + v.strikes + ' of 3' : '');
  else text = 'Playing';
  st.className = 'status ' + cls; st.innerHTML = text;
  document.querySelectorAll('.team').forEach((el, t) => {
    el.classList.toggle('control', v.control === t && !stealing);
    el.classList.toggle('steal', !!(stealing && v.steal.team === t));
  });
  // Answers: draw what's revealed; animate only the ones new since the last snapshot.
  const before = new Set(prev && prev.qn === v.qn && prev.shown ? prev.shown.map((s) => s[0]) : []);
  const animate = !!prev && !fresh;
  if (!animate) { g.classList.add('noanim'); }
  const slots = g.querySelectorAll('.slot');
  let k = 0;
  (v.shown || []).forEach(([i, text, pts]) => {
    const el = slots[i]; if (!el) return;
    el.querySelector('.ans').textContent = text; el.querySelector('.pts').textContent = pts;
    if (!animate || before.has(i)) { el.classList.add('flipped'); return; }
    const wait = 120 + k * 450; k++;
    setTimeout(() => { el.classList.add('flipped'); el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); Sound.ding(i === 0); }, wait);
  });
  if (!animate) { void g.offsetWidth; g.classList.remove('noanim'); }
  if (!prev) return;
  let t = k ? 120 + k * 450 + 250 : 0;
  if (v.survey && !prev.survey) Sound.roll();
  // A new X since the last snapshot: show as many X's as it carries (the strike count, or one for a miss).
  if ((v.x || 0) > (prev.x || 0)) { setTimeout(() => flashX(v.xn || 1), t); t += 1650; }
  if (prev.phase === 'faceoff' && prev.fo && prev.fo.stage !== 'buzzed' && v.fo.stage === 'buzzed') Sound.buzz(v.fo.winner);   // missed the face-off snapshot
  const decided = v.fo.stage === 'decided' && !(prev.fo && prev.fo.stage === 'decided');
  if ((v.over && !prev.over) || decided) setTimeout(() => Sound.fanfare(), t + 150);
  // The round is over: the GIF comes back once the last answers and the fanfare have had their moment.
  if (v.over && !prev.over && prev.qn === v.qn) setTimeout(() => { if (view && view.qn === v.qn && view.phase === 'board' && view.over) showMeme(view); }, t + 2500);
}
let xTimer = null;
function flashX(n) {
  const f = $('flash'), k = Math.max(1, Math.min(3, n || 1));
  f.innerHTML = '<div class="x">✕</div>'.repeat(k);
  f.className = 'n' + k; void f.offsetWidth; f.classList.add('on');
  clearTimeout(xTimer); xTimer = setTimeout(() => f.classList.remove('on'), 1500);
  Sound.strike();
}

// ---------- start ----------
// The github.io copy has no relay: say where TV mode runs instead of retrying forever.
if (/\.github\.io$/.test(location.hostname)) {
  $('wCode').textContent = 'TV';
  $('wHow').innerHTML = 'TV mode runs at <b>ff.eventurelog.ca/tv</b>. This copy is the iPad-only version.';
  $('soundHint').hidden = true; $('wNew').hidden = true;
  return;
}
const fromHash = /^#([A-Z]{4})$/.exec(location.hash);
if (fromHash) { code = fromHash[1]; connect(); } else newRoom();
draw();
})();
