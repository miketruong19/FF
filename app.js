(function () {
'use strict';
const MAX = 8;
const KEY = 'family-feud-state-v1';
const $ = (id) => document.getElementById(id);

// ---------- state ----------
function defaultState() {
  return {
    questions: [], flags: [], sheetName: '',
    teams: [{ name: 'Team A', score: 0 }, { name: 'Team B', score: 0 }],
    qi: 0, phase: 'setup', round: null, gmView: false, qHidden: false, setupOpen: false, sound: true, xmas: false, ny: false, swapSides: false,
    timer: true, clock: null,   // the 30-second answer timer: on or off, and the countdown under way (clockSync)
  };
}
function qMult(i) { const q = S.questions[i]; return q && q.mult ? q.mult : 1; }
function newRound(mult) {
  return {
    revealed: Array(MAX).fill(false), pot: 0, strikes: 0, control: null,
    mult: mult || 1,        // 1 = normal, 2 = double round, 3 = triple round; pot holds raw survey points
    steal: null,            // { team, result: null | 'hit' | 'miss' } once the playing team has 3 strikes
    over: false, winner: null, msg: '',   // set once the pot has been awarded
    // face-off: stage idle | armed | buzzed | second | decided | redo; foDone once Play/Pass is chosen
    fo: { stage: 'idle', winner: null, lead: null, guesses: [null, null] },
    foDone: false,
  };
}
let S = defaultState();
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage full or blocked */ } }
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    S = Object.assign(defaultState(), s);
    if (S.round && S.round.fo && (S.round.fo.stage === 'armed' || S.round.fo.stage === 'countdown')) S.round.fo.stage = 'idle';
    if (S.round && S.round.foDone === undefined) S.round.foDone = S.phase === 'board';   // saves from older versions
    if (S.phase === 'faceoff' && S.round && S.round.fo.stage !== 'idle') S.phase = 'board';
    if (S.phase !== 'setup' && (!S.questions.length || !S.round)) S.phase = 'setup';
    return true;
  } catch (e) { S = defaultState(); return false; }
}
const cur = () => S.questions[S.qi];
const tname = (t) => S.teams[t].name || (t === 0 ? 'Team A' : 'Team B');
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- spreadsheet parsing ----------
function parseRows(rows) {
  const questions = [], flags = [];
  let seenHeader = false;
  // The question in Tagalog and Vietnamese: optional columns, right after Multiplier unless a header row
  // names them elsewhere. Sheets without them load as before.
  let colTl = 2 + 2 * MAX, colVi = 3 + 2 * MAX, colHint = 4 + 2 * MAX, colIcon = 5 + 2 * MAX;   // Theme: an emoji for the TV's big question card
  rows.forEach((r, idx) => {
    const rowNo = idx + 1;
    const cells = (r || []).map((c) => (c == null ? '' : String(c).trim()));
    if (cells.every((c) => c === '')) return;
    const q = cells[0] || '';
    // header row: first non-empty row whose first cell says "question" and has no numeric points
    if (!seenHeader && !questions.length && /question/i.test(q) && !isNum(cells[2])) {
      seenHeader = true;
      // "Answer hints (TL / VI)" mentions both languages, so it's matched first.
      cells.forEach((c, i) => { if (/^(theme|emoji|icon)$/i.test(c)) colIcon = i; else if (/hint/i.test(c)) colHint = i; else if (/tagalog|filipino/i.test(c)) colTl = i; else if (/vietnam|việt/i.test(c)) colVi = i; });
      return;
    }
    seenHeader = true;
    const problems = [], warns = [], answers = [];
    const hints = String(cells[colHint] || '').split('|').map((h) => h.trim());   // GM-only, per answer slot
    if (!q) problems.push('no question text');
    for (let k = 0; k < MAX; k++) {
      const a = cells[1 + 2 * k] || '', p = cells[2 + 2 * k] || '';
      if (!a && !p) continue;
      if (!a) { problems.push('answer ' + (k + 1) + ' is blank but has points'); continue; }
      if (!isNum(p)) { problems.push('answer ' + (k + 1) + ' ("' + a + '") has bad points "' + p + '"'); continue; }
      const ans = { text: a, points: Math.round(Number(p)) };
      if (hints[k] && hints[k].replace(/\//g, '').trim()) ans.hint = hints[k];
      answers.push(ans);
    }
    if (!answers.length && q) problems.push('no answers');
    if (problems.length) { flags.push({ row: rowNo, level: 'bad', msg: 'Row ' + rowNo + ' skipped: ' + problems.join('; ') }); return; }
    for (let i = 1; i < answers.length; i++) if (answers[i].points > answers[i - 1].points) { warns.push('points are not in rank order'); break; }
    const total = answers.reduce((t, a) => t + a.points, 0);
    if (total > 100) { flags.push({ row: rowNo, level: 'bad', msg: 'Row ' + rowNo + ' skipped: points total ' + total + ', more than 100 people' }); return; }
    const mRaw = String(cells[1 + 2 * MAX] || '').replace(/[x×\s]/gi, '');
    let mult = 1;
    if (mRaw !== '') { if (['1', '2', '3'].includes(mRaw)) mult = Number(mRaw); else warns.push('multiplier "' + cells[1 + 2 * MAX] + '" is not 1, 2 or 3, using ×1'); }
    if (warns.length) flags.push({ row: rowNo, level: 'warn', msg: 'Row ' + rowNo + ' loaded, but ' + warns.join('; ') });
    const item = { q, answers, mult, row: rowNo };
    if (cells[colTl]) item.tl = cells[colTl];
    if (cells[colVi]) item.vi = cells[colVi];
    // Theme: an emoji, or giphy:<id> for a GIF from Giphy (the TV loads it from media.giphy.com).
    const gif = /^giphy:([A-Za-z0-9]{6,40})$/.exec(cells[colIcon] || '');
    if (gif) item.gif = gif[1]; else if (cells[colIcon] && [...cells[colIcon]].length <= 8) item.icon = cells[colIcon];
    questions.push(item);
  });
  return { questions, flags };
}
function isNum(s) { return s !== '' && s != null && isFinite(Number(s)); }

function handleFile(file) {
  const info = $('fileInfo');
  info.textContent = 'Reading ' + file.name + '…';
  const isCsv = /\.csv$/i.test(file.name) || /csv/.test(file.type);
  const reader = new FileReader();
  reader.onerror = () => { info.textContent = 'Could not read file.'; };
  reader.onload = () => {
    try {
      applyQuestions(parseSheet(reader.result, isCsv ? 'string' : 'array'), file.name);
    } catch (e) {
      info.textContent = 'Could not parse file: ' + (e && e.message ? e.message : e);
    }
  };
  if (isCsv) reader.readAsText(file); else reader.readAsArrayBuffer(file);
}

function parseSheet(data, type) {
  const wb = XLSX.read(data, { type });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return parseRows(XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }));
}
function applyQuestions(res, name) {
  S.questions = res.questions; S.flags = res.flags; S.sheetName = name;
  if (name === 'Christmas' || name === 'Pamily Christmas') { S.xmas = true; S.ny = false; }   // the Christmas set brings the Christmas look; the switch turns it off
  if (name === 'New Year') { S.ny = true; S.xmas = false; }   // and the New Year set brings the New Year look
  S.phase = 'setup'; S.round = null; S.qi = 0; S.setupOpen = false;
  clearUndo(); save(); render();
}
// Question sets that ship with the app (CSV files next to index.html, cached for offline use).
const BUILT_IN = [
  { file: 'game-night.csv', name: 'Game night' },
  { file: 'filipino-vietnamese-family.csv', name: 'Family favorites' },
  { file: 'family-questions.csv', name: 'Everyday family' },
  { file: 'two-families.csv', name: 'Two families' },
  { file: 'christmas.csv', name: 'Christmas' },
  { file: 'pamily-pheud.csv', name: 'Pamily Pheud' },
  { file: 'pamily-christmas.csv', name: 'Pamily Christmas' },
  { file: 'new-year.csv', name: 'New Year' },
  { file: 'trivia.csv', name: 'Trivia' },
];
async function loadBuiltIn(i, quiet) {
  const set = BUILT_IN[i];
  if (!quiet && S.questions.length) {
    const inGame = S.round && S.phase !== 'setup';
    if (!confirm('Replace your ' + S.questions.length + ' questions with "' + set.name + '"?' + (inGame ? '\nThis also ends the game in progress.' : ''))) return;
  }
  $('fileInfo').textContent = 'Loading ' + set.name + '…';
  try {
    const r = await fetch(set.file);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    applyQuestions(parseSheet(await r.text(), 'string'), set.name);
  } catch (e) {
    $('fileInfo').textContent = 'Could not load ' + set.name + '. Check the internet connection and try again.';
  }
}

// ---------- team photos ----------
// One photo per team, picked from the iPad's photos or camera. Each is shrunk on
// the iPad to PHOTO_SIDE px on its longest side and kept in this browser's
// IndexedDB, so it survives reloads and works offline. Photos never leave the
// iPad: nothing here sends them anywhere, and they aren't in the repo or on Pages.
const PHOTO_SIDE = 1024;
let photos = [null, null];   // data: URLs, or null for a team with no photo
function photoStore(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('family-feud', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('photos');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('photos', mode);
      const req = fn(tx.objectStore('photos'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}
async function loadPhotos() {
  for (let t = 0; t < 2; t++) {
    try { photos[t] = (await photoStore('readonly', (s) => s.get('team' + t))) || null; } catch (e) { photos[t] = null; }
  }
  showPhotos();
}
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, PHOTO_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')); };
    img.src = url;
  });
}
async function setPhoto(t, file) {
  try {
    const data = await shrinkPhoto(file);
    await photoStore('readwrite', (s) => s.put(data, 'team' + t));
    photos[t] = data;
    showPhotos(); TV.photo(t);
  } catch (e) {
    toast('Could not use that photo. Try another one.');
  }
}
async function removePhoto(t) {
  if (!confirm('Remove the photo for ' + tname(t) + '?')) return;
  try { await photoStore('readwrite', (s) => s.delete('team' + t)); } catch (e) { /* already gone */ }
  photos[t] = null;
  showPhotos(); TV.photo(t);
}
function showPhotos() {
  document.querySelectorAll('img[data-photo]').forEach((img) => {
    const p = photos[Number(img.dataset.photo)];
    img.hidden = !p;
    if (p) img.src = p; else img.removeAttribute('src');
  });
  for (let t = 0; t < 2; t++) {
    document.querySelector('[data-photo-pick="' + t + '"]').textContent = photos[t] ? 'Change photo' : 'Add photo';
    document.querySelector('[data-photo-remove="' + t + '"]').hidden = !photos[t];
  }
}

// ---------- TV mode ----------
// Only when this page is served by the relay in server/ (ff.eventurelog.ca), never on github.io.
// The iPad stays the whole game. Joined to a TV's room (the 4-letter code on the TV), it sends a
// small snapshot of what the players can see after every change: answers only once revealed, never
// the GM's list. Photos go once, shrunk to 256px. If the line drops, the game carries on here and the
// TV catches up from the next snapshot. The room also keeps a backup of the game for Resume.
const TV_PHOTO_SIDE = 1024;   // the winner's photo fills the TV at the end
const TV_PHOTO_MAX = 300 * 1024;   // characters of data: URL; the room refuses more (shared/room.js LIMITS.photo)
// Joined to a TV room (even while reconnecting): the iPad is the GM console, the TV the game screen.
const consoleMode = () => document.body.classList.contains('console');
let tvX = 0, tvXn = 1;   // counts the X flashes (and how many X's the last one showed) (strikes, face-off misses, missed steals), so the TV flashes each once
function tvView() {
  const v = { phase: S.phase, teams: [0, 1].map((t) => ({ name: tname(t), score: S.teams[t].score })) };
  if (S.xmas) v.xmas = true;
  if (S.ny) v.ny = true;
  const r = S.round, q = cur();
  if (S.phase === 'setup' || !r || !q) { v.phase = 'setup'; return v; }
  v.qn = S.qi + 1; v.qs = S.questions.length;
  // The question stays off the TV until the face-off buzzers go live.
  const veiled = S.phase === 'faceoff' && !r.fo.seen && (r.fo.stage === 'idle' || r.fo.stage === 'countdown');
  v.q = S.qHidden || veiled ? null : q.q; v.veiled = veiled;
  if (v.q != null) { if (q.tl) v.tl = q.tl; if (q.vi) v.vi = q.vi; if (q.icon) v.icon = q.icon; if (q.gif) v.gif = q.gif; }
  v.mult = r.mult || 1; v.n = q.answers.length;
  v.shown = [];
  q.answers.forEach((a, i) => { if (r.revealed[i]) v.shown.push([i, a.text, a.points]); });
  v.strikes = r.strikes; v.pot = potValue(); v.control = r.control; v.foDone = !!r.foDone;
  v.fo = { stage: r.fo.stage, winner: r.fo.winner, lead: r.fo.lead, cd: r.fo.cd };
  v.steal = r.steal ? { team: r.steal.team, result: r.steal.result } : null;
  v.over = !!r.over; v.winner = r.over ? r.winner : null; v.msg = r.over ? r.msg : '';
  // The time left as it stands now; the TV counts down by itself from there. publish() fills in `left`.
  if (S.clock) v.timer = { n: S.clock.n, run: S.clock.end != null, paused: S.clock.paused, left: S.clock.left, end: S.clock.end };
  v.survey = busy; v.x = tvX; v.xn = tvXn; v.passed = !!r.passed;
  return v;
}
function shrinkData(data, side, max) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      // As sharp as fits: lower the JPEG quality step by step until it's under the size cap.
      let out = null;
      for (const q of [0.85, 0.75, 0.65, 0.55, 0.45]) { out = c.toDataURL('image/jpeg', q); if (!max || out.length <= max) break; }
      resolve(!max || out.length <= max ? out : null);
    };
    img.onerror = () => resolve(null);
    img.src = data;
  });
}
const TV = (() => {
  const LS = 'family-feud-tv';
  let available = false, ws = null, code = null, key = null, want = false, state = 'off', note = '';
  let synced = false, tries = 0, retryTimer = null, pingTimer = null, heardAt = 0, lastView = '', lastBackup = '', backupTimer = null, queued = false, offer = null;
  const stats = { sent: 0, bytes: 0 };   // read by the tests
  const saved = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } };
  function remember() {
    try { if (code && key) localStorage.setItem(LS, JSON.stringify({ code, key })); else localStorage.removeItem(LS); } catch (e) {}
    // The code and key also ride in the address, so a reload (even one that lost storage) rejoins as host.
    try { history.replaceState(null, '', code && key ? '#tv=' + code + '.' + key : location.pathname + location.search); } catch (e) {}
  }
  function fromHash() { const m = /^#tv=([A-Z]{4})\.([\w-]{8,})$/.exec(location.hash); return m ? { code: m[1], key: m[2] } : null; }
  function raw(s) { if (!ws || ws.readyState !== 1) return false; ws.send(s); stats.sent++; stats.bytes += s.length; return true; }
  function send(obj) { return state === 'live' && raw(JSON.stringify(obj)); }
  function connect() {
    clearTimeout(retryTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
    state = tries ? 'retry' : 'connecting'; paint();
    let sock;
    // The code in the address routes the socket to its room on Cloudflare; the Node relay ignores it.
    try { sock = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?code=' + code); } catch (e) { return lost(); }
    ws = sock; heardAt = Date.now();
    sock.onopen = () => { heardAt = Date.now(); sock.send(JSON.stringify(key ? { t: 'host', code, key } : { t: 'host', code })); };
    sock.onmessage = (e) => { heardAt = Date.now(); let m; try { m = JSON.parse(e.data); } catch (x) { return; } onMessage(m); };
    sock.onclose = (e) => {
      if (ws !== sock) return;
      if (e.code === 4000) {   // another iPad with this game's key took over
        ws = null; want = false; offer = null;   // storage is shared with the tab that took over, so leave it
        note = 'Another iPad took over this game.'; state = 'off'; paint(); return;
      }
      lost();
    };
  }
  function lost() {
    ws = null;
    if (!want) { state = 'off'; paint(); return; }
    tries++; state = 'retry'; paint();
    retryTimer = setTimeout(connect, Math.min(10000, 700 * 2 ** Math.min(tries, 4)));
  }
  function onMessage(m) {
    if (m.t === 'joined') {
      key = m.key; tries = 0; note = ''; remember();
      lastView = ''; lastBackup = '';
      const b = m.backup;
      // Offer Resume only to an iPad with no game of its own that hasn't fed this room yet.
      offer = b && !synced && S.phase === 'setup' && !S.round && (!bootHadSave || b.phase !== 'setup') ? b : null;
      state = 'live'; paint();
      if (!offer) syncAll();
    } else if (m.t === 'error' && (m.reason === 'taken' || m.reason === 'nocode' || m.reason === 'slow')) {
      const c = code;
      want = false; code = key = null; offer = null; remember();
      if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; }
      note = m.reason === 'taken' ? c + ' already has a game master. If that’s not you, press N on the TV for a new code.' : m.reason === 'slow' ? 'Too many wrong codes from this network. Try again in an hour.' : 'No game with code ' + c + '. Check the code on the TV.';
      state = 'off'; paint();
    } else if (m.t === 'backup') applyBackup(m);
  }
  // Everything the room should hold, sent fresh. Held back while "Resume game" is on offer, so an
  // empty iPad can't overwrite the room's game, photos or TV picture before the GM decides.
  function syncAll() { synced = true; lastView = ''; lastBackup = ''; publish(); sendPhotos(); backupSoon(0); }
  function publish() {
    if (state !== 'live' || offer) return;
    const view = tvView(), same = JSON.stringify(view);   // compared by when the timer ends, not by the time left, which always differs
    if (same === lastView) return;
    if (view.timer) { view.timer.left = clockLeft(); delete view.timer.end; }
    if (raw(JSON.stringify({ t: 'view', view }))) lastView = same;
  }
  function backupSoon(ms) {
    // While "Resume game" is on offer, this iPad's (empty) game must not overwrite the room's backup.
    if (state !== 'live' || offer) return;
    clearTimeout(backupTimer);
    backupTimer = setTimeout(() => {
      const s = JSON.stringify({ t: 'backup', state: S });
      if (s !== lastBackup && state === 'live' && raw(s)) lastBackup = s;
    }, ms == null ? 2000 : ms);
  }
  async function sendPhoto(t) {
    if (offer) return;
    const data = photos[t] ? await shrinkData(photos[t], TV_PHOTO_SIDE, TV_PHOTO_MAX) : null;
    send({ t: 'photo', team: t, data });
  }
  function sendPhotos() { sendPhoto(0); sendPhoto(1); }
  async function applyBackup(m) {
    if (!m.state) { toast('Nothing to resume yet.'); offer = null; paint(); return; }
    S = Object.assign(defaultState(), m.state);
    S.gmView = false; S.clock = null;   // whoever is answering gets a fresh 30 seconds
    if (S.round && S.round.fo && (S.round.fo.stage === 'armed' || S.round.fo.stage === 'countdown')) S.round.fo.stage = 'idle';
    builtFor = -1;
    save(); clearUndo();
    for (let t = 0; t < 2; t++) {
      const data = m.photos && m.photos[t];
      if (data && !photos[t]) { try { await photoStore('readwrite', (s) => s.put(data, 'team' + t)); photos[t] = data; } catch (e) {} }
    }
    offer = null;
    showPhotos(); render(); paint(); syncAll(); toast('Game resumed');
    fillTranslations();
  }
  // Each side pings; a line that has gone quiet for 25 s is treated as dropped.
  pingTimer = setInterval(() => {
    if (!ws || ws.readyState !== 1) return;
    if (Date.now() - heardAt > 25000) { try { ws.close(); } catch (e) {} if (ws) lost(); return; }
    raw('{"t":"ping"}');
  }, 10000);
  window.addEventListener('online', () => { if (want && state !== 'live') { tries = Math.max(tries, 1); connect(); } });
  function paint() {
    $('tvCard').hidden = !available;
    if (!available) return;
    const on = want || state === 'live';
    if (consoleMode() !== on) {
      document.body.classList.toggle('console', on);
      builtFor = -1;                                   // redraw the board in the other style
      if (S.phase !== 'setup' && !S.setupOpen) render();
    }
    $('tvJoin').hidden = on; $('tvLive').hidden = !on;
    const dot = (cls) => '<span class="tv-dot ' + cls + '"></span>';
    if (state === 'live') $('tvState').innerHTML = dot('live') + 'On the TV: <b>' + esc(code) + '</b>';
    else if (state === 'retry') $('tvState').innerHTML = dot('retry') + 'Reconnecting to <b>' + esc(code || '') + '</b>… the game carries on here.';
    else if (state === 'connecting') $('tvState').innerHTML = dot('') + 'Connecting to <b>' + esc(code || '') + '</b>…';
    $('tvHint').textContent = note || (on ? '' : 'On the TV, open ' + location.host + '/tv, then type the 4-letter code it shows.');
    $('tvHint').hidden = !$('tvHint').textContent;
    $('tvResume').hidden = !offer;
    if (offer) $('tvResumeInfo').textContent = offer.teams[0] + ' ' + offer.scores[0] + ' – ' + offer.teams[1] + ' ' + offer.scores[1] + (offer.phase === 'setup' ? '' : ' · question ' + offer.question + ' of ' + offer.questions);
    const pill = $('tvPill');
    pill.hidden = !on;
    pill.innerHTML = state === 'live' ? dot('live') + 'TV ' + esc(code) : dot('retry') + 'TV reconnecting';
  }
  return {
    stats,
    init() {
      if (/\.github\.io$/.test(location.hostname)) return;   // the solo build: no relay there
      fetch('api/info', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
        if (!j || !j.ff) return;
        available = true;
        const s = fromHash() || saved();
        if (s) { code = s.code; key = s.key; want = true; connect(); } else paint();
      }).catch(() => {});
    },
    join(text) {
      const c = String(text || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (c.length !== 4) { note = 'Type the 4 letters shown on the TV.'; paint(); return; }
      const s = saved();
      code = c; key = s && s.code === c ? s.key : null; want = true; tries = 0; note = ''; connect();
    },
    stop() { want = false; clearTimeout(retryTimer); code = key = null; offer = null; note = ''; remember(); if (ws) { const w = ws; ws = null; w.onclose = null; try { w.close(); } catch (e) {} } state = 'off'; paint(); },
    resume() { if (!send({ t: 'resume' })) toast('Not connected to the TV right now.'); },
    // Called after anything on screen changes; several in one tick send one snapshot.
    changed() {
      clockSync();
      if (offer && S.phase !== 'setup') { offer = null; paint(); syncAll(); }   // a new game started here instead of resuming
      if (queued || state !== 'live') return; queued = true; queueMicrotask(() => { queued = false; publish(); backupSoon(); }); },
    photo(t) { if (state === 'live') { sendPhoto(t); backupSoon(); } },
    paint,
  };
})();

// A GM-only answer hint, "Tagalog / Vietnamese", as small labelled words. Never sent to the TV.
function hintHtml(h) {
  const [tl, vi] = String(h).split('/').map((s) => (s || '').trim());
  const parts = (tl ? '<i>TL</i>' + esc(tl) : '') + (tl && vi ? ' · ' : '') + (vi ? '<i>VI</i>' + esc(vi) : '');
  return parts ? '<span class="hint">' + parts + '</span>' : '';
}

// The question's Tagalog and Vietnamese lines, if the set has them.
function trLines(q) {
  return (q.tl ? '<div><b>TL</b>' + esc(q.tl) + '</div>' : '') + (q.vi ? '<div><b>VI</b>' + esc(q.vi) + '</div>' : '');
}

// Saves made before a built-in set had its Tagalog and Vietnamese lines: fill them in from the set
// for questions whose English text matches exactly. A translation already there (typed by the GM,
// or from the set) is never replaced. Runs on load and after Resume; offline it uses the cached sets.
async function fillTranslations() {
  const qs = S.questions;
  if (!qs.length) return false;
  const known = new Map();
  for (const set of BUILT_IN) {
    try {
      const r = await fetch(set.file);
      if (!r.ok) continue;
      for (const q of parseSheet(await r.text(), 'string').questions) if (q.tl || q.vi) known.set(q.q, q);
    } catch (e) { /* not reachable or cached: try again next time */ }
  }
  if (S.questions !== qs) return false;   // the set was replaced meanwhile
  let changed = false;
  qs.forEach((q) => {
    const k = known.get(q.q);
    if (!k) return;
    if (!q.tl && k.tl) { q.tl = k.tl; changed = true; }
    if (!q.vi && k.vi) { q.vi = k.vi; changed = true; }
    q.answers.forEach((a) => {       // answer hints, for answers whose text matches exactly
      if (a.hint) return;
      const ka = k.answers.find((x) => x.text === a.text);
      if (ka && ka.hint) { a.hint = ka.hint; changed = true; }
    });
  });
  if (!changed) return false;
  save();
  builtFor = -1;   // the board's answer tiles carry the hints
  // Redraw unless the GM is mid-ruling behind a cover; the TV gets the lines either way.
  if (!$('curtain').classList.contains('active') && !$('gmPanel').classList.contains('active')) render(); else TV.changed();
  return true;
}

// ---------- setup screen ----------
function renderSetup() {
  $('nameA').value = S.teams[0].name; $('nameB').value = S.teams[1].name;
  $('fileInfo').textContent = S.questions.length ? (S.questions.length + ' question' + (S.questions.length === 1 ? '' : 's') + (S.sheetName ? ' (from ' + S.sheetName + ')' : '')) : 'No questions yet. Add one or upload a sheet.';
  $('btnStart').disabled = !S.questions.length;
  $('btnContinue').style.display = (S.phase !== 'setup' && S.round) ? '' : 'none';
  $('startHint').textContent = S.phase !== 'setup' && S.round ? ('A game is in progress: ' + tname(0) + ' ' + S.teams[0].score + ' – ' + tname(1) + ' ' + S.teams[1].score + ', question ' + (S.qi + 1) + '. Start game resets scores.') : '';
  $('flags').innerHTML = S.flags.map((f) => '<div class="flag ' + f.level + '">' + esc(f.msg) + '</div>').join('');
  if (S.questions.length) {
    $('qlist').innerHTML = '<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="margin:0">Questions (tap Edit to fix)</h2><button id="btnExport" class="small">Download as .csv</button></div><table class="qs"><tr><th>#</th><th>Question</th><th>Answers (points)</th><th></th></tr>' +
      S.questions.map((q, i) => {
        const total = q.answers.reduce((t, a) => t + a.points, 0);
        return '<tr><td class="n">' + (i + 1) + '</td><td>' + esc(q.q) + ((q.mult || 1) > 1 ? '<span class="mbadge">×' + q.mult + '</span>' : '') + '</td><td class="ans">' +
          q.answers.map((a) => '<b>' + esc(a.text) + '</b> (' + a.points + ')').join(', ') +
          ' <div class="tot' + (total > 100 ? ' bad' : '') + '">' + total + ' of 100 people</div></td>' +
          '<td class="act"><button data-edit="' + i + '">Edit</button><button data-up="' + i + '"' + (i === 0 ? ' disabled' : '') + '>▲</button><button data-down="' + i + '"' + (i === S.questions.length - 1 ? ' disabled' : '') + '>▼</button><button data-del="' + i + '" class="danger">✕</button></td></tr>';
      }).join('') + '</table></div>';
  } else $('qlist').innerHTML = '';
  TV.changed();
}
// ---------- undo ----------
// Every game action saves a snapshot first; Undo puts the last one back. The list is cleared on a new question.
let undoStack = [];
function snap() { return JSON.stringify({ round: S.round, teams: S.teams, phase: S.phase, qi: S.qi }); }
function doAction(label, fn) {
  const before = snap();
  const out = fn();
  if (snap() !== before) { undoStack.push({ label, data: before }); if (undoStack.length > 40) undoStack.shift(); renderUndo(); }
  return out;
}
function clearUndo() { undoStack = []; renderUndo(); }
function renderUndo() {
  const b = $('btnUndo'), u = undoStack[undoStack.length - 1];
  b.disabled = !u;
  b.textContent = u ? '↶ Undo: ' + u.label : '↶ Undo';
  // After leaving a round in play (goQuestion), the face-off and end screens offer it back too.
  const back = u && u.label.startsWith('Back to question') ? '↶ ' + u.label : '';
  document.querySelectorAll('.back-round').forEach((x) => { x.hidden = !back; x.textContent = back; });
}
function undo() {
  const u = undoStack.pop(); if (!u) return;
  const d = JSON.parse(u.data);
  S.round = d.round; S.teams = d.teams; S.phase = d.phase; if (d.qi != null) S.qi = d.qi;
  builtFor = -1; pendingX = []; celebrate = false; busy = false;
  save(); render(); renderUndo();
  toast('Undid: ' + u.label);
}
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}
function ansLabel(i) { const a = cur().answers[i]; return a ? a.text : 'answer'; }
function questionsChanged(editedIndex) {
  // keep the game state sane if questions change mid-game
  if (S.qi >= S.questions.length) S.qi = Math.max(0, S.questions.length - 1);
  if (!S.questions.length) { S.phase = 'setup'; S.round = null; }
  else if (S.round && (editedIndex == null || editedIndex === S.qi)) {
    S.round = newRound(qMult(S.qi));
    if (S.phase === 'board') S.phase = 'faceoff';   // the question changed, so its face-off starts over
  }
  builtFor = -1; clearUndo();
  save(); renderSetup();
}
function deleteQ(i) {
  if (!confirm('Delete question ' + (i + 1) + '?\n' + S.questions[i].q)) return;
  S.questions.splice(i, 1);
  questionsChanged(null);
}
function moveQ(i, d) {
  const j = i + d; if (j < 0 || j >= S.questions.length) return;
  const t = S.questions[i]; S.questions[i] = S.questions[j]; S.questions[j] = t;
  if (S.qi === i) S.qi = j; else if (S.qi === j) S.qi = i;
  builtFor = -1; save(); renderSetup();
}
function exportCsv() {
  const cell = (v) => { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const head = ['Question']; for (let k = 1; k <= MAX; k++) head.push('Answer ' + k, 'Points ' + k);
  head.push('Multiplier', 'Question (Tagalog)', 'Question (Vietnamese)', 'Answer hints (TL / VI)', 'Theme');
  const lines = [head.join(',')];
  S.questions.forEach((q) => {
    const r = [cell(q.q)];
    for (let k = 0; k < MAX; k++) { const a = q.answers[k]; r.push(a ? cell(a.text) : '', a ? a.points : ''); }
    const hints = q.answers.map((a) => a.hint || ''); while (hints.length && !hints[hints.length - 1]) hints.pop();
    r.push(q.mult || 1, cell(q.tl || ''), cell(q.vi || ''), cell(hints.join(' | ')), cell(q.gif ? 'giphy:' + q.gif : q.icon || ''));
    lines.push(r.join(','));
  });
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'family-feud-questions.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- question editor ----------
let edIndex = -1, edMultVal = 1;
function setEdMult(m) { edMultVal = m; $('edMult').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.m) === m)); }
function buildEditor() {
  const rows = $('edRows');
  rows.innerHTML = '';
  for (let k = 0; k < MAX; k++) {
    const d = document.createElement('div');
    d.className = 'ed-row';
    d.innerHTML = '<span class="n">' + (k + 1) + '</span><input type="text" class="a" maxlength="60" placeholder="Answer ' + (k + 1) + '" data-k="' + k + '">' +
      '<input type="number" class="p" inputmode="numeric" min="0" max="100" placeholder="pts" data-k="' + k + '">';
    rows.appendChild(d);
  }
}
function openEditor(i) {
  edIndex = i;
  const q = i >= 0 ? S.questions[i] : null;
  $('edTitle').textContent = q ? 'Edit question ' + (i + 1) : 'Add a question';
  $('edQ').value = q ? q.q : '';
  $('edQtl').value = q && q.tl ? q.tl : ''; $('edQvi').value = q && q.vi ? q.vi : '';
  setEdMult(q && q.mult ? q.mult : 1);
  const as = $('edRows').querySelectorAll('input.a'), ps = $('edRows').querySelectorAll('input.p');
  for (let k = 0; k < MAX; k++) {
    as[k].value = q && q.answers[k] ? q.answers[k].text : '';
    ps[k].value = q && q.answers[k] ? q.answers[k].points : '';
  }
  editorCheck();
  $('qEditor').classList.add('active');
  if (!q) setTimeout(() => $('edQ').focus(), 50);
}
function closeEditor() { $('qEditor').classList.remove('active'); }
function readEditor() {
  const as = $('edRows').querySelectorAll('input.a'), ps = $('edRows').querySelectorAll('input.p');
  const answers = [], errors = [];
  for (let k = 0; k < MAX; k++) {
    const a = as[k].value.trim(), p = ps[k].value.trim();
    if (!a && !p) continue;
    if (!a) { errors.push('answer ' + (k + 1) + ' has points but no text'); continue; }
    if (!isNum(p) || Number(p) < 1) { errors.push('answer ' + (k + 1) + ' needs points (at least 1)'); continue; }
    answers.push({ text: a, points: Math.round(Number(p)) });
  }
  const total = answers.reduce((t, x) => t + x.points, 0);
  const q = $('edQ').value.trim();
  if (!q) errors.push('question text is empty');
  if (!answers.length) errors.push('add at least one answer');
  if (total > 100) errors.push('points total ' + total + ', but only 100 people were asked');
  return { q, answers, total, errors };
}
function editorCheck() {
  const r = readEditor();
  $('edSum').textContent = r.total;
  $('edSum').className = 'sum ' + (r.total > 100 ? 'bad' : 'ok');
  $('edMsg').textContent = r.errors.length ? r.errors[0] : (100 - r.total) + ' people gave other answers. Answers are sorted by points when you save.';
  $('edSave').disabled = r.errors.length > 0;
}
function saveEditor() {
  const r = readEditor();
  if (r.errors.length) { editorCheck(); return; }
  r.answers.sort((a, b) => b.points - a.points);   // rank order: top answer first
  const old = edIndex >= 0 ? S.questions[edIndex] : null;   // keep GM hints on answers whose text didn't change
  if (old) r.answers.forEach((a) => { const o = old.answers.find((x) => x.text === a.text); if (o && o.hint) a.hint = o.hint; });
  const item = { q: r.q, answers: r.answers, mult: edMultVal };
  const tl = $('edQtl').value.trim(), vi = $('edQvi').value.trim();
  if (tl) item.tl = tl;
  if (vi) item.vi = vi;
  if (edIndex >= 0) S.questions[edIndex] = item; else S.questions.push(item);
  closeEditor();
  questionsChanged(edIndex >= 0 ? edIndex : -1);
}
function readNames() {
  S.teams[0].name = $('nameA').value.trim() || 'Team A';
  S.teams[1].name = $('nameB').value.trim() || 'Team B';
}
function startGame() {
  clearUndo();
  readNames();
  S.teams[0].score = 0; S.teams[1].score = 0;
  S.qi = 0; S.round = newRound(qMult(0)); S.qHidden = false; S.gmView = false;
  S.phase = 'faceoff'; S.setupOpen = false; save(); render();
}
function continueGame() { readNames(); S.setupOpen = false; save(); render(); }
function gotoSetup() {
  const go = () => { S.setupOpen = true; S.gmView = false; save(); render(); };
  if (consoleMode()) go(); else curtain(MSG_TO_GM, go);
}

// ---------- sound ----------
// All sounds are generated in code (Web Audio), so they work offline and need no sound files.
const Sound = (() => {
  let ac = null, unlocked = false;
  function ctx() {
    if (!S.sound || consoleMode()) return null;   // joined to a TV: the TV plays the sounds
    try {
      if (!ac) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ac = new C(); }
      if (ac.state === 'suspended') ac.resume();
      return ac;
    } catch (e) { return null; }
  }
  function unlock() {
    // iPad Safari only allows sound after a tap; also ask to play even with the silent switch on.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    const c = ctx(); if (!c || unlocked) return;
    try { const buf = c.createBuffer(1, 1, 22050), src = c.createBufferSource(); src.buffer = buf; src.connect(c.destination); src.start(0); unlocked = true; } catch (e) {}
  }
  function tone(c, o) {
    const t0 = c.currentTime + (o.t || 0), d = o.d || .3, v = o.v || .2;
    const osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t0);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t0 + d);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + (o.a || .005));
    if (o.hold) g.gain.setValueAtTime(v, t0 + d - .06);   // flat buzzer, then cut
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    osc.connect(g); g.connect(c.destination);
    osc.start(t0); osc.stop(t0 + d + .05);
  }
  function hit(c, t, d, v) {
    const len = Math.max(1, Math.floor(c.sampleRate * d)), buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t0 = c.currentTime + t;
    f.type = 'highpass'; f.frequency.value = 1200;
    src.buffer = buf; g.gain.setValueAtTime(v, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    src.connect(f); f.connect(g); g.connect(c.destination); src.start(t0);
  }
  const safe = (fn) => (...args) => { const c = ctx(); if (!c) return; try { fn(c, ...args); } catch (e) { if (window.__ffFast) console.error('sound: ' + e.message); } };
  return {
    unlock,
    buzz: safe((c, team) => { const f = team === 0 ? 587 : 784; tone(c, { f, d: .4, type: 'square', v: .09, hold: true }); tone(c, { f: f * 2, d: .4, v: .05, hold: true }); }),
    early: safe((c) => tone(c, { f: 140, d: .12, type: 'square', v: .06 })),
    tick: safe((c, go) => tone(c, go ? { f: 1046, d: .35, type: 'triangle', v: .18 } : { f: 660, d: .12, type: 'triangle', v: .12 })),
    ding: safe((c, top) => {
      const bell = (f, t) => { tone(c, { f, t, d: 1.4, v: .22 }); tone(c, { f: f * 2, t, d: .7, v: .07 }); tone(c, { f: f * 3, t, d: .35, v: .03 }); };
      bell(1318.5, 0); if (top) bell(1760, .16);
    }),
    // Time's up: two falling notes, so nobody takes it for a strike.
    timeUp: safe((c) => { tone(c, { f: 330, d: .3, type: 'square', v: .1, hold: true }); tone(c, { f: 220, t: .32, d: .8, type: 'square', v: .1, hold: true }); }),
    strike: safe((c) => { tone(c, { f: 118, d: .9, type: 'sawtooth', v: .16, hold: true }); tone(c, { f: 124, d: .9, type: 'square', v: .08, hold: true }); }),
    roll: safe((c, secs) => { for (let t = 0; t < secs; t += .045) hit(c, t, .05, .03 + .22 * (t / secs)); }),
    fanfare: safe((c) => { [523, 659, 784, 1047].forEach((f, i) => tone(c, { f, t: i * .12, d: i === 3 ? .7 : .22, type: 'triangle', v: .16 })); }),
    win: safe((c) => {
      const n = [523, 659, 784, 1047, 784, 1047, 1319];
      n.forEach((f, i) => tone(c, { f, t: i * .14, d: i === n.length - 1 ? 1.2 : .25, type: 'triangle', v: .16 }));
    }),
  };
})();
// The Christmas and New Year looks, on this iPad and (through the snapshot) on the TV. Only one is on at a time.
function renderLook() {
  document.body.classList.toggle('xmas', !!S.xmas);
  const b = $('btnXmas'); b.textContent = '🎄 Christmas look: ' + (S.xmas ? 'on' : 'off'); b.setAttribute('aria-pressed', String(!!S.xmas));
  document.body.classList.toggle('ny', !!S.ny);
  const n = $('btnNy'); n.textContent = '🎆 New Year look: ' + (S.ny ? 'on' : 'off'); n.setAttribute('aria-pressed', String(!!S.ny));
}
function toggleLook() { S.xmas = !S.xmas; if (S.xmas) S.ny = false; save(); renderLook(); TV.changed(); }
function toggleNyLook() { S.ny = !S.ny; if (S.ny) S.xmas = false; save(); renderLook(); TV.changed(); }
function renderTimerBtn() { const b = $('btnTimer'); b.textContent = '⏱ 30-second timer: ' + (S.timer ? 'on' : 'off'); b.setAttribute('aria-pressed', String(!!S.timer)); }
function toggleTimer() { S.timer = !S.timer; save(); renderTimerBtn(); TV.changed(); }
function toggleSound() { S.sound = !S.sound; save(); if (S.sound) { Sound.unlock(); Sound.ding(false); } renderSoundBtns(); }
function renderSoundBtns() { document.querySelectorAll('.btn-sound').forEach((b) => { b.textContent = S.sound ? '🔊 Sound on' : '🔇 Sound off'; }); }

// ---------- the answer timer ----------
// 30 seconds for whoever has to answer: from the moment the question shows, then afresh for the
// player who buzzed, for every answer after that, and for the steal. At zero it only says so: no
// strike, no points, nothing revealed; the game master rules as always.
// S.clock = { key, n, left, end, paused }. `end` is when it runs out (null while it stands still), so
// an iPad that slept or reloaded shows the right time; `n` is new for every countdown, so each one
// buzzes at most once on each screen.
const CLOCK_MS = () => window.__ffTimerMs || 30000;   // tests only: a shorter one
const LATE_MS = 1500;                                  // found out later than this (the iPad was asleep): no buzzer
const clockLeft = () => (S.clock ? (S.clock.end == null ? S.clock.left : S.clock.end - Date.now()) : 0);
// Who has to answer what, as text; a different text is a new countdown. Null when nobody has to.
function turnKey() {
  const r = S.round;
  if (!S.timer || !r || !cur()) return null;
  if (S.phase === 'faceoff' && r.fo.stage === 'armed') return S.qi + ' question';
  if (S.phase !== 'board' && !(S.phase === 'faceoff' && r.fo.stage === 'buzzed')) return null;
  const c = guessContext();
  return c && [S.qi, c.kind, c.team, r.strikes, r.revealed.filter(Boolean).length].join(' ');
}
// It stands still while an answer is being checked ("Survey says…", a cover, the answer list) and in Setup.
const clockHeld = () => busy || S.setupOpen || $('curtain').classList.contains('active') || $('gmPanel').classList.contains('active');
function clockSync() {
  const was = JSON.stringify(S.clock), key = turnKey();
  if (!key) S.clock = null;
  else {
    if (!S.clock || S.clock.key !== key) startClock(key);
    const c = S.clock, run = !c.paused && !clockHeld();
    if (run && c.end == null) c.end = Date.now() + c.left;
    else if (!run && c.end != null) { c.left = Math.max(0, c.end - Date.now()); c.end = null; }
  }
  if (JSON.stringify(S.clock) !== was) save();
  paintClock();
}
function startClock(key) { S.clock = { key, n: Math.max(Date.now(), (S.clock ? S.clock.n : 0) + 1), left: CLOCK_MS(), end: null, paused: false }; }
function pauseClock() { if (S.clock && clockLeft() > 0) { S.clock.paused = !S.clock.paused; TV.changed(); } }
function restartClock() { if (S.clock) { startClock(S.clock.key); TV.changed(); } }
let buzzedClock = 0, timeUpTimer = null;
function paintClock() {
  const c = S.clock, left = clockLeft(), up = !!c && left <= 0;
  document.querySelectorAll('.clk').forEach((el) => {
    el.hidden = !c;
    if (!c) return;
    el.classList.toggle('low', !up && left <= 5000); el.classList.toggle('up', up); el.classList.toggle('still', c.paused);
    const text = up ? 'Time’s up' : String(Math.ceil(left / 1000)), b = el.querySelector('b');
    if (b.textContent !== text) b.textContent = text;
    const p = el.querySelector('[data-clk="pause"]'), label = c.paused ? 'Resume the timer' : 'Pause the timer';
    if (!p) return;   // the cover shows only the number
    p.disabled = up;
    if (p.title !== label) { p.textContent = c.paused ? '▶' : '❚❚'; p.title = label; p.setAttribute('aria-label', label); }
  });
  if (!up || c.end == null || buzzedClock === c.n) return;
  buzzedClock = c.n;
  if (left < -LATE_MS) return;
  Sound.timeUp();
  if (consoleMode()) return;   // joined to a TV: the TV shows it
  const f = $('timeUp'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  clearTimeout(timeUpTimer); timeUpTimer = setTimeout(() => f.classList.remove('on'), 1800);
}
setInterval(paintClock, 100);
document.addEventListener('visibilitychange', paintClock);

// ---------- face-off (buzz screen) ----------
// The buzz screen only decides who answers first. After the buzz the game moves to the board,
// where the face-off guesses are checked and revealed.
const fast = () => !!window.__ffFast;                 // tests only: shorter pauses
const BUZZ_HOLD_MS = () => (fast() ? 400 : 1600);     // how long the buzz winner stays lit
const SUSPENSE_MS = () => (fast() ? 80 : 1400);       // "Survey says..." pause
const COUNT_MS = () => (fast() ? 120 : 1000);         // one beat of the 3-2-1 before the question shows
let buzzT1 = 0, toBoardTimer = null, countTimer = null;
// Arm: the question stays hidden while the room counts 3-2-1, then it shows and the buzzers go live.
// A tap during the count is ignored (it flashes, like a tap before arming) so nobody can jump the gun.
function arm() {
  const fo = S.round.fo, round = S.round;
  if (undoStack.length && undoStack[undoStack.length - 1].label.startsWith('Back to question')) clearUndo();   // the new round has begun
  fo.stage = 'countdown'; fo.cd = 3; fo.winner = null; fo.lead = null;
  Sound.tick(false); renderFaceoff();
  clearInterval(countTimer);
  countTimer = setInterval(() => {
    if (S.round !== round || S.phase !== 'faceoff' || round.fo.stage !== 'countdown') { clearInterval(countTimer); return; }
    round.fo.cd--;
    if (round.fo.cd > 0) { Sound.tick(false); renderFaceoff(); return; }
    clearInterval(countTimer);
    round.fo.stage = 'armed'; delete round.fo.cd;
    Sound.tick(true); renderFaceoff();
  }, COUNT_MS());
}
function zoneTap(side, ts) {
  const fo = S.round.fo;
  if (fo.stage === 'armed') {
    // On a TV game the next screen is the answer list, and the iPad is still between the
    // players: cover it until the game master asks for the answers. The buzz can be undone.
    if (consoleMode()) { undoStack.push({ label: 'Buzz', data: snap() }); renderUndo(); fo.cover = true; }
    fo.stage = 'buzzed'; fo.winner = side; buzzT1 = ts; fo.lead = null;
    Sound.buzz(side);
    save(); renderFaceoff();
    const round = S.round;
    clearTimeout(toBoardTimer);
    toBoardTimer = setTimeout(() => {
      if (S.round === round && S.phase === 'faceoff' && round.fo.stage === 'buzzed') { S.phase = 'board'; save(); render(); }
    }, BUZZ_HOLD_MS());
  } else if (fo.stage === 'buzzed' && side !== fo.winner && fo.lead == null) {
    fo.lead = Math.max(1, Math.round(ts - buzzT1));
    save(); renderFaceoff();
  } else if (fo.stage === 'idle' || fo.stage === 'countdown') {
    const z = zoneEl(side);
    z.classList.remove('early'); void z.offsetWidth; z.classList.add('early');
    Sound.early();
  }
}
function zoneEl(side) { return document.querySelector('.zone[data-side="' + side + '"]'); }
function renderFaceoff() {
  document.querySelector('.fo-zones').classList.toggle('swap', !!S.swapSides);
  $('btnSwapSides').setAttribute('aria-pressed', String(!!S.swapSides));
  const q = cur(), fo = S.round.fo;
  const m = S.round.mult || 1;
  $('foQn').innerHTML = 'Question ' + (S.qi + 1) + ' of ' + S.questions.length + (m > 1 ? ' <span class="mbadge" style="font-size:14px;padding:2px 10px">' + (m === 2 ? 'DOUBLE' : 'TRIPLE') + ' POINTS</span>' : '');
  const veiled = !fo.seen && (fo.stage === 'idle' || fo.stage === 'countdown');
  $('foQ').textContent = veiled ? 'The question shows when the buzzers go live.' : q.q;
  $('foQ').classList.toggle('veiled', veiled);
  $('foTr').innerHTML = veiled ? '' : trLines(q);
  $('btnArm').disabled = fo.stage !== 'idle';
  $('btnArm').textContent = fo.stage === 'countdown' ? 'Get ready…' : fo.stage === 'armed' ? 'Armed…' : 'Arm buzzers';
  for (let s = 0; s < 2; s++) {
    const z = zoneEl(s);
    z.querySelector('.zone-name').textContent = tname(s);
    const big = z.querySelector('.zone-big');
    const wasCount = z.classList.contains('count'), text = fo.stage === 'countdown' ? String(fo.cd) : 'BUZZ';
    z.classList.toggle('count', fo.stage === 'countdown');
    if (big.textContent !== text) { big.textContent = text; if (fo.stage === 'countdown' && wasCount) { z.classList.remove('count'); void z.offsetWidth; z.classList.add('count'); } }
    z.classList.toggle('armed', fo.stage === 'armed');
    z.classList.toggle('winner', fo.stage === 'buzzed' && fo.winner === s);
    z.querySelector('.zone-sub').textContent = fo.stage === 'buzzed' && fo.winner === s ? (fo.lead > 0 ? 'FIRST by ' + fo.lead + ' ms' : 'FIRST!') : '';
    z.querySelector('.zone-guess').innerHTML = '';
  }
  const b = $('foBottom');
  if (fo.stage === 'idle') b.innerHTML = '<div class="fo-msg">One player from each team, hands ready. Tap <b>Arm buzzers</b> to count down and show the question.</div>';
  else if (fo.stage === 'countdown') b.innerHTML = '<div class="fo-msg big">' + fo.cd + '…</div>';
  else if (fo.stage === 'armed') b.innerHTML = '<div class="fo-msg big">Buzz! First touch wins.</div>';
  else b.innerHTML = '<div class="fo-msg big">' + esc(tname(fo.winner)) + ' buzzed first! Going to the board…</div>';
  TV.changed();
}
function skipFaceoff() { clearInterval(countTimer); S.round.control = null; S.round.foDone = true; S.phase = 'board'; save(); render(); }

// ---------- checking an answer (face-off, play and steal) ----------
// GM taps Check answer -> red cover -> picks what the player said (or X) -> green cover -> one tap plays it out.
function guessContext() {
  const r = S.round; if (!r || r.over) return null;
  if (!r.foDone) {
    const fo = r.fo;
    if (fo.stage === 'buzzed') return { kind: 'fo', team: fo.winner };
    if (fo.stage === 'second') return { kind: 'fo', team: 1 - fo.winner };
    return null;
  }
  if (r.steal && !r.steal.result) return { kind: 'steal', team: r.steal.team };
  if (r.strikes < 3) return { kind: 'play', team: r.control };
  return null;
}
let pendingCtx = null, gmSel = null;
function openCheck() {
  const c = guessContext(); if (!c) return;
  if (S.gmView) showGmPanel(c); else curtain(MSG_TO_GM, () => showGmPanel(c));
}
function showGmPanel(c, sel) {
  pendingCtx = c;
  const q = cur();
  $('gmWho').textContent = c.team != null ? 'What did ' + tname(c.team) + ' say?' : 'What did they say?';
  $('gmCtx').textContent = c.kind === 'fo' ? 'Face-off' : c.kind === 'steal' ? 'Steal: one guess' : 'Strikes so far: ' + S.round.strikes + ' of 3';
  $('gmMiss').textContent = c.kind === 'fo' ? '✗ Not on board' : c.kind === 'steal' ? '✗ Steal missed' : '✗ Strike';
  $('gmList').innerHTML = q.answers.map((a, i) => '<button data-i="' + i + '" class="' + (S.round.revealed[i] ? 'done' : '') + '"' + (S.round.revealed[i] ? ' disabled' : '') + '><span>' + (i + 1) + '. ' + esc(a.text) + '</span><span class="p">' + a.points + '</span></button>').join('');
  selectGm(sel == null ? null : sel);
  $('gmPanel').classList.add('active');
  TV.changed();
}
// Tapping an answer (or X) only selects it; nothing counts until Lock in.
function selectGm(idx) {
  gmSel = idx;
  $('gmList').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', Number(b.dataset.i) === idx));
  $('gmMiss').classList.toggle('sel', idx === -1);
  const ok = $('gmOk');
  ok.disabled = idx == null;
  if (idx == null) ok.textContent = 'Pick an answer';
  else if (idx < 0) ok.textContent = 'Lock in: ' + $('gmMiss').textContent;
  else { const a = cur().answers[idx]; ok.textContent = 'Lock in: ' + a.text + ' (' + a.points + ')'; }
}
function closeGm() { if (!$('gmPanel').classList.contains('active')) return; $('gmPanel').classList.remove('active'); TV.changed(); }
function gmChoose(idx) {
  const c = pendingCtx; if (!c || idx == null) return;
  pendingCtx = null; gmSel = null; closeGm();
  // Nothing is applied yet: the GM can still go back and change the ruling from the green screen.
  // Change ruling goes through the red cover, so a player tapping it can't open the answer list.
  curtain(MSG_TO_PLAYERS, () => playOut(c, idx), 'Tap to reveal', () => curtain(MSG_TO_GM, () => showGmPanel(c, idx)));
}
let busy = false;
function playOut(c, idx) {
  const round = S.round;
  S.gmView = false; busy = true; save(); renderBoard();
  Sound.roll(SUSPENSE_MS() / 1000);
  setTimeout(() => {
    busy = false;
    if (S.round !== round || S.phase !== 'board') return;
    doAction(idx >= 0 ? ansLabel(idx) : c.kind === 'play' ? 'Strike' : 'Miss', () => {
      if (c.kind === 'fo') foPick(c.team, idx);
      else if (c.kind === 'steal') { if (idx >= 0) reveal(idx); else stealMissed(); }
      else { if (idx >= 0) reveal(idx); else strike(); }
    });
    save(); renderBoard();
  }, SUSPENSE_MS());
}
function foPick(team, idx) {
  const fo = S.round.fo, q = cur();
  fo.guesses[team] = idx;
  if (idx >= 0) reveal(idx); else queueX(1);
  const other = 1 - fo.winner;
  if (team === fo.winner) {
    if (idx === 0) decide(fo.winner);
    else fo.stage = 'second';
  } else {
    const a = fo.guesses[fo.winner], b = idx;
    if (a < 0 && b < 0) fo.stage = 'redo';
    else if (b < 0) decide(fo.winner);
    else if (a < 0) decide(other);
    else {
      const pa = q.answers[a].points, pb = q.answers[b].points;
      if (pb > pa) decide(other);
      else if (pa > pb) decide(fo.winner);
      else decide(a < b ? fo.winner : other); // same points: higher-ranked answer wins
    }
  }
}
function decide(team) { S.round.fo.stage = 'decided'; S.round.control = team; celebrate = true; }
function redo() { S.round.fo = newRound().fo; S.round.fo.seen = true; S.phase = 'faceoff'; save(); render(); }
function playOrPass(pass) {
  if (pass) S.round.control = 1 - S.round.control;
  S.round.passed = !!pass;
  S.round.foDone = true; save(); renderBoard();
}
const X_MS = 1500;
let xTimer = null;
function flashX(n) {
  if (consoleMode()) return;
  const f = $('strikeFlash');
  f.innerHTML = '<div class="x">✕</div>'.repeat(Math.max(1, Math.min(3, n || 1)));
  f.classList.remove('active'); void f.offsetWidth; f.classList.add('active');
  clearTimeout(xTimer); xTimer = setTimeout(() => f.classList.remove('active'), X_MS);
  Sound.strike();
}
let pendingX = [], celebrate = false;   // effects waiting for the players' view: how many X's each flash shows
// A strike shows as many X's as the team now has; a face-off miss or a missed steal shows one.
function queueX(n) { pendingX.push(n || 1); tvX++; tvXn = n || 1; }
const MSG_TO_GM = 'Turn the iPad toward you, GM. Nobody else should see the screen.';
const MSG_TO_PLAYERS = 'Turn the iPad back toward the players.';
let curtainNext = null;
let curtainBackFn = null;
function curtain(msg, next, sub, back) {
  const toGm = msg === MSG_TO_GM;
  curtainBackFn = back || null;
  $('curtainMsg').textContent = msg;
  $('curtainSub').textContent = sub || "Tap anywhere when it's safe";
  $('curtainIcon').textContent = toGm ? '🔒' : '👥';
  $('curtain').className = 'active ' + (toGm ? 'gm' : 'players') + (back ? ' can-back' : '');
  curtainNext = next;
  TV.changed();
}
function hideCurtain() { curtainNext = null; curtainBackFn = null; if ($('curtain').className) { $('curtain').className = ''; TV.changed(); } }

// ---------- board ----------
let builtFor = -1;
let shown = Array(MAX).fill(false);   // which slots the PLAYERS have seen flipped (view-only)
function reveal(i) {
  const q = cur(), r = S.round;
  if (!q.answers[i] || r.revealed[i]) return false;
  r.revealed[i] = true;
  if (!r.over) r.pot += q.answers[i].points;   // answers shown after the round is decided don't score
  if (r.steal && !r.steal.result) {
    r.steal.result = 'hit';
    awardPot(r.steal.team, tname(r.steal.team) + ' stole the pot!');
  } else if (S.phase === 'board' && r.foDone && !r.over && r.control != null && q.answers.every((a, k) => r.revealed[k])) {
    awardPot(r.control, tname(r.control) + ' cleared the board!');
  }
  save();
  return true;
}
function potValue() { return S.round.pot * (S.round.mult || 1); }
function setMult(m) { if (S.round.over) return; S.round.mult = m; save(); renderBoard(); }
function awardPot(t, msg) {
  const r = S.round, v = potValue();
  S.teams[t].score += v;
  r.msg = msg + (v ? ' +' + v : '');
  r.pot = 0; r.over = true; r.winner = t; celebrate = true;
  if (r.steal && !r.steal.result) r.steal.result = 'miss';
}
function stealMissed() {
  const r = S.round;
  if (!r.steal || r.steal.result) return;
  r.steal.result = 'miss';
  queueX(1);
  awardPot(r.control, 'Steal missed. The pot stays with ' + tname(r.control));
  save(); renderBoard();
}
function revealAll() {
  const q = cur();
  q.answers.forEach((a, i) => { S.round.revealed[i] = true; });   // no points added: leftover answers don't count
  save(); renderBoard();
}
function strike() {
  const r = S.round;
  if (r.strikes >= 3 || r.over || !r.foDone) return;
  r.strikes++;
  if (r.strikes === 3 && r.control != null && !r.steal) r.steal = { team: 1 - r.control, result: null };
  queueX(r.strikes);
  save(); renderBoard();
}
function givePot(t) {
  if (!S.round.pot || !S.round.foDone) return;
  awardPot(t, 'The pot goes to ' + tname(t));
  save(); renderBoard();
}
function editScore(t) {
  const v = prompt('Score for ' + tname(t) + ':', S.teams[t].score);
  if (v == null) return;
  const n = Number(v);
  if (!isFinite(n)) return;
  S.teams[t].score = Math.round(n); save(); renderBoard();
}
function finishGame() { S.phase = 'end'; S.gmView = false; save(); render(); Sound.win(); }
function playAgain() {
  clearUndo();
  S.teams[0].score = 0; S.teams[1].score = 0;
  S.qi = 0; S.round = newRound(qMult(0)); S.qHidden = false; S.gmView = false;
  S.phase = 'faceoff'; save(); render();
}
function renderEnd() {
  const a = S.teams[0].score, b = S.teams[1].score;
  $('endWinner').textContent = a === b ? "It's a tie!" : 'Winner: ' + tname(a > b ? 0 : 1) + '!';
  for (let t = 0; t < 2; t++) {
    const el = document.querySelector('#end .e-team.t' + t);
    el.querySelector('.e-name').textContent = tname(t);
    el.querySelector('.e-score').textContent = S.teams[t].score;
    el.classList.toggle('won', S.teams[t].score > S.teams[1 - t].score);
  }
  TV.changed();
}
// A round has started and its pot hasn't been given: leaving it loses the pot and what's on the board.
function roundInPlay() {
  const r = S.round;
  return !!r && !r.over && (r.fo.stage !== 'idle' || r.pot > 0 || r.strikes > 0 || r.revealed.some(Boolean));
}
function goQuestion(delta) {
  const n = S.qi + delta;
  const finishing = delta > 0 && n >= S.questions.length;
  if (!finishing && (n < 0 || n >= S.questions.length)) return;
  // ◀ and ▶ sit next to Hide: a stray tap mid-round asks first, and Undo can still bring the round back.
  const inPlay = roundInPlay();
  if (inPlay && !confirm('Leave question ' + (S.qi + 1) + '? This round is still in play' + (S.round.pot ? ', and its pot of ' + potValue() + ' isn’t given to a team yet' : '') + '.\nUndo brings it back.')) return;
  const before = { label: 'Back to question ' + (S.qi + 1), data: snap() };
  clearUndo();
  if (inPlay) { undoStack.push(before); renderUndo(); }
  if (finishing) { finishGame(); return; }
  S.qi = n; S.round = newRound(qMult(n)); S.qHidden = false;   // multiplier comes from the question
  S.phase = 'faceoff'; save(); render();
}
function toggleQ() { S.qHidden = !S.qHidden; save(); renderBoard(); }
function toggleGm() {
  if (S.gmView) curtain(MSG_TO_PLAYERS, () => { S.gmView = false; save(); renderBoard(); });
  else curtain(MSG_TO_GM, () => { S.gmView = true; save(); renderBoard(); });
}
function buildBoard() {
  const q = cur(), g = $('grid');
  g.innerHTML = '';
  for (let i = 0; i < MAX; i++) {
    const a = q.answers[i];
    const el = document.createElement('div');
    el.className = 'slot' + (a ? '' : ' empty');
    el.dataset.i = i;
    el.innerHTML = '<div class="inner"><div class="face front"><span>' + (i + 1) + '</span></div>' +
      '<div class="face back"><span class="ans">' + (a ? esc(a.text) : '') + (a && a.hint ? hintHtml(a.hint) : '') + '</span><span class="pts">' + (a ? a.points : '') + '</span></div></div>';
    g.appendChild(el);
  }
  builtFor = S.qi;
  pendingX = []; celebrate = false;
  shown = S.round.revealed.slice();      // after a reload, no replay animation
  g.classList.add('noanim');
  g.querySelectorAll('.slot').forEach((el, i) => { el.classList.toggle('flipped', shown[i]); el.classList.toggle('revealed', S.round.revealed[i]); });
  void g.offsetWidth; g.classList.remove('noanim');
}
// An answer stays on one line: a long one shrinks until it fits its tile (so does its GM hint),
// down to MIN_TILE_PX. Same rule as the TV (#12), on the iPad's board and GM console.
const MIN_TILE_PX = 11, TIGHT_PX = 16;
function fitTiles() {
  const fit = (el, ok, min = MIN_TILE_PX) => {
    el.style.fontSize = '';
    if (ok()) return;
    let hi = parseFloat(getComputedStyle(el).fontSize), lo = min;
    for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2; el.style.fontSize = mid + 'px'; if (ok()) lo = mid; else hi = mid; }
    el.style.fontSize = lo + 'px';
  };
  $('grid').querySelectorAll('.slot:not(.empty) .ans').forEach((ans) => {
    const slot = ans.closest('.slot');
    slot.classList.remove('tight');
    if (!ans.clientWidth) return;   // not on screen
    const hint = ans.querySelector('.hint');
    // The GM's hint is small print and may go smaller (7px) than the answer.
    const both = () => { if (hint && hint.offsetParent) fit(hint, () => hint.scrollWidth <= ans.clientWidth + 1, 7); fit(ans, () => ans.scrollWidth <= ans.clientWidth + 1); };
    both();
    // Still small (an upright iPad): drop the capitals and shrink the points box, then fit again.
    if (parseFloat(getComputedStyle(ans).fontSize) < TIGHT_PX) { slot.classList.add('tight'); both(); }
  });
  // A team's name in the bar under the board shrinks to fit too (down to 12px) instead of being cut.
  document.querySelectorAll('.b-bottom .team .tname').forEach((n) => { if (n.clientWidth) fit(n, () => n.scrollWidth <= n.clientWidth && [...n.children].every((c) => !c.offsetParent || c.getBoundingClientRect().right <= n.getBoundingClientRect().right + 0.5), 12); });
}
window.addEventListener('resize', () => { if ($('board').classList.contains('active')) fitTiles(); });
function renderBoard() {
  const q = cur(), r = S.round, g = $('grid');
  if (builtFor !== S.qi || g.children.length !== MAX) buildBoard();
  $('bQn').textContent = 'Question ' + (S.qi + 1) + ' of ' + S.questions.length;
  $('bQ').textContent = S.qHidden ? '(question hidden)' : q.q;
  $('bQ').classList.toggle('hidden', S.qHidden);
  $('bTr').innerHTML = S.qHidden ? '' : trLines(q);
  $('btnEye').textContent = S.qHidden ? 'Show' : 'Hide';
  $('btnPrev').disabled = S.qi === 0;
  const last = S.qi >= S.questions.length - 1;
  $('btnNext').textContent = last ? 'Finish game' : '▶';
  $('btnNext').classList.toggle('primary', last);
  $('pot').textContent = potValue();
  $('potLbl').textContent = (r.mult || 1) > 1 ? 'POT ×' + r.mult : 'POT';
  document.querySelectorAll('.mult button').forEach((b) => { b.classList.toggle('on', Number(b.dataset.mult) === (r.mult || 1)); b.disabled = r.over; });
  document.querySelectorAll('.sbox').forEach((b, i) => b.classList.toggle('on', i < r.strikes));
  if (consoleMode()) {
    const c = busy ? null : guessContext();
    $('btnStrike').disabled = !c;
    $('btnStrike').textContent = !c ? '✗' : c.kind === 'fo' ? '✗ Not on board' : c.kind === 'steal' ? '✗ Steal missed' : '✗ Strike';
  } else {
    $('btnStrike').disabled = r.strikes >= 3 || r.over || !r.foDone;
    $('btnStrike').textContent = 'STRIKE';
  }
  $('btnRevealAll').disabled = !r.foDone && !r.over;
  document.querySelectorAll('.give').forEach((b) => { b.disabled = !r.foDone; });
  const st = $('bStatus'), stealing = r.steal && !r.steal.result;
  const checkBtn = consoleMode() ? '<span class="hint">Tap the answer they gave, or ✗</span>' : '<button class="primary" data-act="check">Check answer</button>';
  let guessing = null;
  if (busy) {
    st.className = 'b-status survey';
    st.innerHTML = '<span class="big">Survey says…</span>';
  } else if (!r.foDone) {
    const fo = r.fo, W = fo.winner != null ? tname(fo.winner) : '', O = fo.winner != null ? tname(1 - fo.winner) : '';
    st.className = 'b-status fo';
    if (fo.stage === 'buzzed') {
      guessing = fo.winner;
      st.innerHTML = '<span>⚡ ' + esc(W) + ' buzzed first' + (fo.lead > 0 ? ' by ' + fo.lead + ' ms' : '') + '. What is the answer?</span>' + checkBtn;
    } else if (fo.stage === 'second') {
      guessing = 1 - fo.winner;
      const g = fo.guesses[fo.winner];
      st.innerHTML = '<span>' + (g < 0 ? esc(W) + ' missed. ' + esc(O) + ', your turn!' : esc(O) + ', beat ' + esc(q.answers[g].text) + ' (' + q.answers[g].points + ')!') + '</span>' + checkBtn;
    } else if (fo.stage === 'decided') {
      st.innerHTML = '<span>' + esc(tname(r.control)) + ' has control!</span><button class="primary" data-act="play">Play</button><button data-act="pass">Pass to ' + esc(tname(1 - r.control)) + '</button>';
    } else if (fo.stage === 'redo') {
      st.innerHTML = '<span>Both missed!</span><button class="primary" data-act="redo">Redo face-off</button>';
    } else st.innerHTML = '<span>Face-off</span>';
  } else if (stealing) {
    guessing = r.steal.team;
    st.className = 'b-status steal';
    st.innerHTML = '<span>' + esc(tname(r.steal.team)) + ' can steal! One guess.</span>' + checkBtn + (consoleMode() ? '' : '<button class="small" id="btnStealMiss" data-act="stealmiss">Steal missed</button>');
  } else if (r.over) {
    st.className = 'b-status over';
    const lastQ = S.qi >= S.questions.length - 1;
    const left = q.answers.some((a, i) => !r.revealed[i]);
    st.innerHTML = '<span>' + esc(r.msg) + '</span>' + (left ? '<button class="small" data-act="revealall">Show the rest</button>' : '') +
      '<button class="small primary" id="btnBannerNext" data-act="next">' + (lastQ ? 'Finish game' : 'Next question ▶') + '</button>';
  } else {
    guessing = r.control;
    st.className = 'b-status play';
    if (r.strikes < 3) st.innerHTML = '<span>' + (r.control != null ? esc(tname(r.control)) + ' is playing' : 'Playing') + '</span>' + checkBtn;
    else st.innerHTML = '<span>3 strikes. Give the pot to a team, or</span><button class="small" id="btnBannerNext" data-act="next">' + (S.qi >= S.questions.length - 1 ? 'Finish game' : 'Next question ▶') + '</button>';
  }
  for (let t = 0; t < 2; t++) {
    const el = document.querySelector('.team.t' + t);
    el.querySelector('.nm').textContent = tname(t);
    el.querySelector('.tscore').textContent = S.teams[t].score;
    // "to <team>" drops out on an upright iPad (index.html), where the button sits in that team's own box.
    const to = document.createElement('span'); to.className = 'give-to'; to.textContent = ' to ' + tname(t);
    el.querySelector('.give').replaceChildren('Give pot', to);
    el.classList.toggle('control', r.control === t);
    el.classList.toggle('stealing', !!(stealing && r.steal.team === t));
    el.classList.toggle('guessing', !r.foDone && guessing === t);
  }
  document.body.classList.toggle('gm', S.gmView);
  $('gmToggle').classList.toggle('on', S.gmView);
  $('gmToggle').textContent = S.gmView ? 'Player view' : 'GM view';
  const slots = g.querySelectorAll('.slot');
  slots.forEach((el, i) => el.classList.toggle('revealed', r.revealed[i]));
  if (S.gmView || consoleMode()) {
    g.classList.add('gm');
    if (consoleMode()) { shown = r.revealed.slice(); pendingX = []; celebrate = false; }
  } else {
    // Leaving GM view (or normal play): snap known-flipped slots, then animate the ones players haven't seen.
    if (g.classList.contains('gm')) {
      g.classList.add('noanim'); g.classList.remove('gm');
      void g.offsetWidth; g.classList.remove('noanim');
    }
    let k = 0;
    slots.forEach((el, i) => {
      if (r.revealed[i] && !shown[i]) {
        shown[i] = true;
        setTimeout(() => {
          el.classList.add('flipped');
          el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
          Sound.ding(i === 0);
        }, 120 + k * 450);
        k++;
      }
    });
    let t = k ? 120 + k * 450 + 250 : 0;
    if (pendingX.length) {
      pendingX.forEach((n, j) => setTimeout(() => flashX(n), t + j * (X_MS + 150)));
      t += pendingX.length * (X_MS + 150); pendingX = [];
    }
    if (celebrate) { celebrate = false; setTimeout(() => Sound.fanfare(), t + 150); }
  }
  fitTiles();
  TV.changed();
}

// ---------- top-level render ----------
function render() {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  const onBoard = S.phase === 'board' && !S.setupOpen;
  $('gmToggle').style.display = onBoard && !consoleMode() ? 'block' : 'none';
  if (!onBoard) document.body.classList.remove('gm');
  closeGm(); hideCurtain(); renderSoundBtns(); renderLook(); renderTimerBtn();
  if (S.phase === 'setup' || S.setupOpen) { $('setup').classList.add('active'); renderSetup(); }
  else if (S.phase === 'faceoff') { $('faceoff').classList.add('active'); renderFaceoff(); }
  else if (S.phase === 'end') { $('end').classList.add('active'); renderEnd(); }
  else if (covered()) { $('cover').classList.add('active'); renderCover(); }
  else { $('board').classList.add('active'); renderBoard(); }
}

// ---------- the cover after a buzz (TV games) ----------
const covered = () => consoleMode() && S.phase === 'board' && !S.setupOpen && !!S.round.fo.cover && !S.round.foDone;
const HOLD_MS = () => (fast() ? 150 : 900);
function renderCover() {
  const t = S.round.fo.winner;
  $('cover').classList.toggle('t0', t === 0); $('cover').classList.toggle('t1', t === 1);
  $('coverWho').textContent = tname(t) + ' buzzed first!';
  $('btnCoverUndo').hidden = !undoStack.length;
  // The answers aren't on the page while it's covered: the board is built when it opens.
  $('grid').innerHTML = ''; builtFor = -1;
  TV.changed();   // the TV goes to the board as before: "<Team> buzzed first!"
}
function uncover() { if (!covered()) return; S.round.fo.cover = false; save(); render(); }
// A hold, not a tap, so a buzzing hand that lands on it can't open it.
let holdTimer = null;
function holdStart(e) {
  e.preventDefault();
  const b = $('btnShowAnswers');
  b.style.setProperty('--hold', HOLD_MS() + 'ms'); b.classList.add('holding');
  clearTimeout(holdTimer); holdTimer = setTimeout(() => { b.classList.remove('holding'); uncover(); }, HOLD_MS());
}
function holdEnd() { clearTimeout(holdTimer); $('btnShowAnswers').classList.remove('holding'); }

// ---------- events ----------
$('file').addEventListener('change', (e) => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });
$('btnStart').addEventListener('click', startGame);
$('btnXmas').addEventListener('click', toggleLook);
$('btnNy').addEventListener('click', toggleNyLook);
$('btnTimer').addEventListener('click', toggleTimer);
document.querySelectorAll('.clk').forEach((el) => el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) (b.dataset.clk === 'pause' ? pauseClock : restartClock)(); }));
$('btnContinue').addEventListener('click', continueGame);
$('btnAddQ').addEventListener('click', () => openEditor(-1));
$('sets').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) loadBuiltIn(Number(b.dataset.set)); });
$('qlist').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'btnExport') exportCsv();
  else if (b.dataset.edit != null) openEditor(Number(b.dataset.edit));
  else if (b.dataset.del != null) deleteQ(Number(b.dataset.del));
  else if (b.dataset.up != null) moveQ(Number(b.dataset.up), -1);
  else if (b.dataset.down != null) moveQ(Number(b.dataset.down), 1);
});
$('edRows').addEventListener('input', editorCheck);
$('edQ').addEventListener('input', editorCheck);
$('edSave').addEventListener('click', saveEditor);
$('edMult').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setEdMult(Number(b.dataset.m)); });
$('edCancel').addEventListener('click', closeEditor);
$('nameA').addEventListener('change', () => { readNames(); save(); });
$('nameB').addEventListener('change', () => { readNames(); save(); });

$('btnArm').addEventListener('click', arm);
$('btnSwapSides').addEventListener('click', () => { S.swapSides = !S.swapSides; save(); renderFaceoff(); });   // the iPad's halves only; the TV is unchanged
$('btnSkipFo').addEventListener('click', skipFaceoff);
$('btnFoSetup').addEventListener('click', gotoSetup);
document.querySelectorAll('.zone').forEach((z) => {
  z.addEventListener('pointerdown', (e) => { zoneTap(Number(z.dataset.side), e.timeStamp); });
  z.addEventListener('contextmenu', (e) => e.preventDefault());
});
$('gmList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  selectGm(Number(b.dataset.i));
});
$('gmMiss').addEventListener('click', () => selectGm(-1));
$('gmOk').addEventListener('click', () => gmChoose(gmSel));
$('curtainBack').addEventListener('click', (e) => { e.stopPropagation(); const f = curtainBackFn; hideCurtain(); if (f) f(); });
$('gmCancel').addEventListener('click', () => { pendingCtx = null; gmSel = null; closeGm(); if (S.gmView) return; curtain(MSG_TO_PLAYERS, null); });
document.querySelectorAll('.btn-sound').forEach((b) => b.addEventListener('click', toggleSound));
document.addEventListener('pointerdown', () => Sound.unlock(), true);
$('curtain').addEventListener('click', () => { const n = curtainNext; hideCurtain(); if (n) n(); });

$('grid').addEventListener('click', (e) => {
  const el = e.target.closest('.slot'); if (!el || el.classList.contains('empty')) return;
  if (consoleMode()) {
    // The GM sees every answer; a tap says "that's what they said". Face-off, play and steal are
    // ruled exactly as Check answer would, with "Survey says…" on the TV. After the round it just shows it.
    const i = Number(el.dataset.i);
    if (busy || S.round.revealed[i]) return;
    const c = guessContext();
    if (c) playOut(c, i);
    else if (doAction(ansLabel(i), () => reveal(i))) renderBoard();
    return;
  }
  if (!S.round.foDone || busy) return;   // face-off answers go through Check answer
  const i = Number(el.dataset.i);
  if (doAction(ansLabel(i), () => reveal(i))) renderBoard();
});
$('btnStrike').addEventListener('click', () => {
  if (!consoleMode()) { doAction('Strike', strike); return; }
  const c = guessContext(); if (c && !busy) playOut(c, -1);   // the TV gets "Survey says…" then the X
});
$('btnUndo').addEventListener('click', undo);
document.querySelectorAll('.back-round').forEach((x) => x.addEventListener('click', undo));
$('btnCoverUndo').addEventListener('click', undo);
$('btnShowAnswers').addEventListener('pointerdown', holdStart);
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => $('btnShowAnswers').addEventListener(ev, holdEnd));
// From a keyboard (Enter or Space), it opens straight away: a key press is never a stray buzz.
$('btnShowAnswers').addEventListener('click', (e) => { if (e.detail === 0) uncover(); });
document.querySelectorAll('.mult button').forEach((b) => b.addEventListener('click', () => doAction('×' + b.dataset.mult, () => setMult(Number(b.dataset.mult)))));
$('bStatus').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'check') openCheck();
  else if (act === 'play') doAction('Play', () => playOrPass(false));
  else if (act === 'pass') doAction('Pass', () => playOrPass(true));
  else if (act === 'redo') redo();
  else if (act === 'stealmiss') doAction('Steal missed', stealMissed);
  else if (act === 'next') goQuestion(1);
  else if (act === 'revealall') doAction('Reveal all', revealAll);
});
$('btnRevealAll').addEventListener('click', () => doAction('Reveal all', revealAll));
$('btnBoardSetup').addEventListener('click', gotoSetup);
$('btnPrev').addEventListener('click', () => goQuestion(-1));
$('btnNext').addEventListener('click', () => goQuestion(1));
$('btnEye').addEventListener('click', toggleQ);
$('btnPlayAgain').addEventListener('click', playAgain);
$('btnEndSetup').addEventListener('click', gotoSetup);
$('gmToggle').addEventListener('click', toggleGm);
document.querySelectorAll('.give').forEach((b) => b.addEventListener('click', () => doAction('Give pot', () => givePot(Number(b.dataset.give)))));
document.querySelectorAll('.tscore').forEach((b) => b.addEventListener('click', () => doAction('Score edit', () => editScore(Number(b.dataset.t)))));
$('btnTvJoin').addEventListener('click', () => TV.join($('tvCode').value));
$('tvCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') TV.join($('tvCode').value); });
$('btnTvStop').addEventListener('click', () => TV.stop());
$('btnTvResume').addEventListener('click', () => TV.resume());
document.querySelectorAll('[data-photo-pick]').forEach((b) => b.addEventListener('click', () => document.querySelector('[data-photo-input="' + b.dataset.photoPick + '"]').click()));
document.querySelectorAll('[data-photo-remove]').forEach((b) => b.addEventListener('click', () => removePhoto(Number(b.dataset.photoRemove))));
document.querySelectorAll('[data-photo-input]').forEach((inp) => inp.addEventListener('change', () => {
  const file = inp.files && inp.files[0];
  inp.value = '';   // so picking the same photo again still fires
  if (file) setPhoto(Number(inp.dataset.photoInput), file);
}));

// ---------- boot ----------
buildEditor();
const hadSave = load();
const bootHadSave = hadSave;
render();
loadPhotos();
TV.init();
if (!hadSave) loadBuiltIn(0, true);   // first launch on this device: start with the game-night set
else fillTranslations();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// No pinch-zoom: two fingers on the screen must never resize the page or shift the buzzers.
// One-finger scrolling still works. (iPad Safari ignores the viewport's user-scalable=no.)
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
// exposed for testing
window.__ff = { get state() { return S; }, parseRows, Sound };
})();
