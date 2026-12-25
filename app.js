'use strict';
const $ = id => document.getElementById(id);
const say = (id, t) => $(id).textContent = t;
const save = (k, v) => { try { localStorage.setItem('sm.'+k, JSON.stringify(v)); } catch (e) {} };
const stored = (k, d) => { try { const v = localStorage.getItem('sm.'+k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };

let pages = [], imported = null, song = { events: [], barStarts: [], length: 0 };
let offset = stored('offset', 0), bpm = stored('bpm', 100), selected = null;

/* ---------- piano voice ---------- */
let ac, out, master;
const voices = new Set();
function audio() {
  if (!ac) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain();
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 6;
    master.connect(comp).connect(ac.destination);
    const re = [0, 1, .45, .22, .12, .07, .04, .02], im = re.map(() => 0);
    out = ac.createPeriodicWave(new Float32Array(re), new Float32Array(im));
    applyMix();
  }
  if (ac.state !== 'running') ac.resume();
}
function note(midi, when, seconds) {
  const o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
  const hz = 440 * 2 ** ((midi - 69) / 12), end = when + Math.max(0.12, seconds);
  o.setPeriodicWave(out); o.frequency.value = hz;
  f.type = 'lowpass'; f.frequency.setValueAtTime(Math.min(9000, hz * 9), when); f.frequency.setTargetAtTime(Math.min(3000, hz * 3), when, .25);
  const peak = 0.22 * (midi < 52 ? 1.1 : midi > 76 ? 0.75 : 1);
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(peak, when + .006);
  g.gain.setTargetAtTime(peak * .12, when + .006, midi < 52 ? 1.1 : .6);
  g.gain.setTargetAtTime(0, end, .07);
  o.connect(f).connect(g).connect(master);
  o.start(when); o.stop(end + .5);
  const v = { o, g }; voices.add(v); o.onended = () => voices.delete(v);
}
function hush() {
  if (!ac) return;
  for (const v of voices) { try { v.g.disconnect(); v.o.stop(); } catch (e) {} }
  voices.clear();
}

/* ---------- mix ---------- */
function applyMix() {
  const m = $('mix').value / 100, vol = $('vol').value / 100;
  // equal-power crossfade: both stay full in the middle third of the range
  const video = Math.min(1, Math.cos(m * Math.PI / 2) * 1.3), piano = Math.min(1, Math.sin(m * Math.PI / 2) * 1.3);
  if (master) master.gain.value = piano * vol * 1.2;
  if (yt && yt.setVolume) { yt.unMute(); yt.setVolume(Math.round(video * vol * 100 * 0.8)); }
  save('mix', +$('mix').value); save('vol', +$('vol').value);
}

/* ---------- YouTube ---------- */
let yt = null, ytReady = false, apiPromise = null;
function videoId(text) {
  try {
    const u = new URL(/^https?:/i.test(text.trim()) ? text.trim() : 'https://' + text.trim());
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com')
      id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/) || [])[1];
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  } catch (e) { return null; }
}
function loadApi() {
  return apiPromise || (apiPromise = new Promise((ok, fail) => {
    window.onYouTubeIframeAPIReady = ok;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; s.remove(); fail(new Error('Could not reach YouTube. Check your connection.')); };
    document.head.appendChild(s);
  }));
}
async function loadVideo() {
  const id = videoId($('link').value);
  if (!id) return say('videoMsg', 'That does not look like a YouTube link.');
  if (location.protocol === 'file:') return say('videoMsg', 'YouTube will not play from a file on disk. Put the folder online or use the start script (see README).');
  say('videoMsg', 'Loading…');
  const changed = stored('link', '') !== $('link').value;
  save('link', $('link').value);
  if (changed) setOffset(0);
  try { await loadApi(); } catch (e) { return say('videoMsg', e.message); }
  $('videoBox').hidden = false;
  if (yt) { yt.cueVideoById(id); return say('videoMsg', ''); }
  yt = new YT.Player('player', {
    videoId: id, playerVars: { playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => { ytReady = true; say('videoMsg', ''); applyMix(); },
      onStateChange: e => { if (e.data !== 1) { hush(); cursor = null; } else audio(); $('play').textContent = e.data === 1 ? 'Pause' : 'Play'; },
      onPlaybackRateChange: () => { hush(); cursor = null; },
      onError: e => say('videoMsg', [101, 150, 153].includes(e.data) ? 'The owner of this video blocks playing it in other apps. Try another upload of the song.' : 'YouTube could not play this video.')
    }
  });
}

/* ---------- synchronised scheduling ---------- */
// YouTube reports its time in coarse steps, so keep a smooth clock that follows it.
let clock = null, cursor = null, solo = null;
function videoTime() {
  if (!ytReady) return 0;
  const raw = yt.getCurrentTime() || 0, now = performance.now() / 1000, rate = yt.getPlaybackRate() || 1;
  if (yt.getPlayerState() !== 1) { clock = null; return raw; }
  if (!clock) clock = { raw, t: raw, at: now };
  const guess = clock.t + (now - clock.at) * rate;
  let t = guess;
  if (raw !== clock.raw) t = Math.abs(raw - guess) > 0.3 ? raw : guess + (raw - guess) * 0.1;
  clock = { raw, t, at: now };
  return t;
}
function schedule() {
  const playing = solo || (ytReady && yt.getPlayerState() === 1);
  const t = solo ? (performance.now() - solo.at) / 1000 + offset : videoTime();
  const rate = solo || !ytReady ? 1 : yt.getPlaybackRate() || 1;
  showClock(t);
  if (!playing || !ac) return;
  const spb = 60 / bpm, ev = song.events;
  if (!cursor || Math.abs(t - cursor.last) > 0.4) { // start or seek
    hush();
    let i = 0; while (i < ev.length && offset + ev[i].t * spb < t - 0.03) i++;
    cursor = { i, last: t };
  }
  cursor.last = t;
  const lag = Math.min(0.3, ac.outputLatency || ac.baseLatency || 0);
  while (cursor.i < ev.length && offset + ev[cursor.i].t * spb < t + 0.2 * rate) {
    const e = ev[cursor.i++];
    const wait = (offset + e.t * spb - t) / rate - lag;
    if (wait > -0.08) note(e.midi, ac.currentTime + Math.max(0, wait), e.dur * spb / rate);
  }
  if (solo && cursor.i >= ev.length && t > offset + song.length * spb + 1) stopSolo();
}
setInterval(schedule, 25);
function showClock(t) {
  $('clock').textContent = Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0');
  const q = (t - offset) / (60 / bpm);
  let bar = 0; for (const s of song.barStarts) if (q >= s) bar++;
  $('barNow').textContent = bar && q < song.length ? 'bar ' + bar : '';
}
function stopSolo() { solo = null; cursor = null; hush(); $('solo').textContent = 'Test piano only'; }

/* ---------- alignment ---------- */
function setOffset(v) { offset = Math.round(v * 100) / 100; save('offset', offset); $('offsetOut').textContent = offset.toFixed(2) + ' s'; cursor = null; hush(); }
function setBpm(v) {
  if (!(v >= 30 && v <= 300)) return false;
  bpm = Math.round(v * 100) / 100; $('bpm').value = bpm; save('bpm', bpm); cursor = null; hush(); return true;
}
const needVideo = () => { if (ytReady) return true; say('syncMsg', 'Load a video first.'); return false; };
$('markStart').onclick = () => {
  if (!needVideo()) return; audio();
  setOffset(videoTime()); say('syncMsg', 'Start marked. Press ⏮ to hear it from there.');
};
function barQuarter(n) {
  if (song.barStarts.length >= n) return song.barStarts[n - 1];
  return (n - 1) * +$('beats').value;
}
$('markBar').onclick = () => {
  if (!needVideo()) return; audio();
  const n = Math.round(+$('barNo').value), dt = videoTime() - offset;
  if (n < 2 || dt <= 0) return say('syncMsg', 'Mark the first note first, then a bar from 2 upward.');
  if (setBpm(barQuarter(n) * 60 / dt)) say('syncMsg', `Tempo set to ${bpm} BPM. A later bar gives a more precise result.`);
  else say('syncMsg', 'That gives an impossible tempo. Check the bar number.');
};
let taps = [];
$('tap').onclick = () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  if (taps.length > 3) {
    const rate = ytReady ? yt.getPlaybackRate() || 1 : 1;
    setBpm(60000 * (taps.length - 1) / (now - taps[0]) / rate);
  }
  say('syncMsg', taps.length > 3 ? `${bpm} BPM from ${taps.length} taps` : 'Keep tapping on the beat…');
};
$('bpm').onchange = e => { if (!setBpm(+e.target.value)) e.target.value = bpm; };
document.querySelectorAll('[data-mult]').forEach(b => b.onclick = () => setBpm(bpm * +b.dataset.mult));
$('nudge').onclick = e => { const n = +e.target.dataset.n; if (n) setOffset(offset + n); };

/* ---------- transport ---------- */
$('play').onclick = () => {
  audio(); if (solo) stopSolo();
  if (!ytReady) return say('videoMsg', 'Load a video first, or use “Test piano only”.');
  applyMix();
  yt.getPlayerState() === 1 ? yt.pauseVideo() : yt.playVideo();
};
$('restart').onclick = () => { audio(); cursor = null; hush(); if (ytReady) yt.seekTo(Math.max(0, offset - 2), true); if (solo) solo.at = performance.now() + 100; };
$('solo').onclick = () => {
  audio();
  if (solo) return stopSolo();
  if (!song.events.length) return say('sheetMsg', 'Add sheet music first.');
  if (ytReady) yt.pauseVideo();
  applyMix();
  solo = { at: performance.now() + 100 }; cursor = null; $('solo').textContent = 'Stop piano';
};
$('mix').value = stored('mix', 50); $('vol').value = stored('vol', 80);
$('mix').oninput = $('vol').oninput = applyMix;

/* ---------- sheet music ---------- */
const keyValue = () => $('key').value === '' ? null : +$('key').value;
function rebuild() {
  song = imported || OMR.timeline(pages.map(p => p.result), +$('beats').value, keyValue());
  cursor = null; hush();
}
function describe() {
  const n = song.events.length;
  say('sheetMsg', n ? `${n} notes ready` + (song.barStarts.length ? `, ${song.barStarts.length} bars.` : '.') : 'No notes found yet.');
}
function draw(pg) {
  const c = pg.canvas, x = c.getContext('2d'), r = pg.result;
  x.drawImage(pg.image, 0, 0, c.width, c.height);
  if (!r.staves.length) return;
  const S = r.staves[0].s;
  x.lineWidth = Math.max(2, S * 0.14); x.textAlign = 'center'; x.font = `bold ${S * 0.8}px system-ui`;
  for (const n of r.notes) {
    const color = n === selected ? '#e11d74' : '#1667e0';
    x.strokeStyle = x.fillStyle = color;
    if (n.rest) x.strokeRect(n.x - S * .8, n.y - S * 1.4, S * 1.6, S * 2.8);
    else { x.beginPath(); x.ellipse(n.x, n.y, S * .85, S * .65, 0, 0, 7); x.stroke(); }
    const len = { 4: 'w', 2: 'h', 1: 'q', 0.5: '8', 0.25: '16', 0.125: '32' }[n.dur] + (n.dot ? '.' : '');
    const acc = n.alter === 1 ? '♯' : n.alter === -1 ? '♭' : n.alter === 0 ? '♮' : '';
    const label = n.rest ? 'rest ' + len : acc + 'CDEFGAB'[((n.d % 7) + 7) % 7] + ' ' + len;
    x.fillText(label, n.x, n.y - S * 1.0);
  }
}
const redraw = () => pages.forEach(draw);
function tapPage(pg, e) {
  const box = pg.canvas.getBoundingClientRect(), r = pg.result;
  const px = (e.clientX - box.left) * pg.canvas.width / box.width, py = (e.clientY - box.top) * pg.canvas.height / box.height;
  if (!r.staves.length) return;
  const S = r.staves[0].s;
  let hit = null, best = S * 1.2;
  for (const n of r.notes) { const d = Math.hypot(n.x - px, (n.y - py) * (n.rest ? .4 : 1)); if (d < best) { best = d; hit = n; } }
  if (!hit) {
    const si = r.staves.findIndex(s => py > s.lines[0] - s.s * 4 && py < s.lines[4] + s.s * 4 && px > s.start);
    if (si < 0) { selected = null; return redraw(); }
    const st = r.staves[si], d = OMR.diatonic(st, py);
    hit = { staff: si, x: px, y: OMR.yOf(st, d), d, alter: null, dur: +$('dur').value, rest: false };
    r.notes.push(hit); rebuild(); describe();
  }
  selected = hit; $('dur').value = hit.dur; redraw();
}
function edit(act) {
  if (!selected) return say('sheetMsg', 'Tap a note first.');
  const pg = pages.find(p => p.result.notes.includes(selected)); if (!pg) return;
  const n = selected, st = pg.result.staves[n.staff];
  if ((act === 'up' || act === 'down') && !n.rest) { n.d += act === 'up' ? 1 : -1; n.y = OMR.yOf(st, n.d); }
  if (act === 'sharp') n.alter = 1;
  if (act === 'flat') n.alter = -1;
  if (act === 'natural') n.alter = 0;
  if (act === 'dot') n.dot = !n.dot;
  if (act === 'rest') { n.rest = !n.rest; if (!n.rest) n.d = OMR.diatonic(st, n.y); }
  if (act === 'dur') n.dur = +$('dur').value;
  if (act === 'del') { pg.result.notes.splice(pg.result.notes.indexOf(n), 1); selected = null; }
  rebuild(); redraw(); describe();
}
document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => edit(b.dataset.act));
$('dur').onchange = () => { if (selected) edit('dur'); };

async function addImage(file) {
  const url = URL.createObjectURL(file), image = new Image();
  image.src = url;
  try { await image.decode(); } catch (e) { throw new Error(`${file.name} could not be opened as a picture.`); }
  const f = Math.min(1, 2400 / Math.max(image.width, image.height));
  const w = Math.round(image.width * f), h = Math.round(image.height * f);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(image, 0, 0, w, h);
  const data = x.getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0; i < gray.length; i++) { gray[i] = data[i*4] * .299 + data[i*4+1] * .587 + data[i*4+2] * .114; sum += gray[i]; }
  if (sum / gray.length < 110) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i]; // dark mode
  const result = OMR.read(gray, w, h);
  c.width = result.w; c.height = result.h; // overlay uses the reader's coordinates
  const pg = { canvas: c, image, result };
  c.onclick = e => tapPage(pg, e);
  pages.push(pg); $('pages').appendChild(c); draw(pg);
  if (!result.staves.length) throw new Error(`No staff lines found in ${file.name}. Use a straight, sharp screenshot.`);
}
function clearSheet() { pages = []; imported = null; selected = null; $('pages').textContent = ''; $('editor').hidden = true; rebuild(); say('sheetMsg', ''); }
$('clear').onclick = clearSheet;
async function addFiles(list) {
  const files = [...list]; if (!files.length) return;
  say('sheetMsg', 'Reading…');
  await new Promise(r => setTimeout(r, 30));
  const problems = [];
  for (const file of files) {
    try {
      if (/\.(midi?|xml|musicxml|mxl)$/i.test(file.name)) {
        const got = /\.midi?$/i.test(file.name) ? Importers.midi(await file.arrayBuffer())
          : Importers.musicxml(/\.mxl$/i.test(file.name) ? await Importers.unzipScore(await file.arrayBuffer()) : await file.text());
        if (!got.events.length) throw new Error(`No notes in ${file.name}.`);
        clearSheet();
        const beats = +$('beats').value, length = Math.max(...got.events.map(e => e.t + e.dur));
        const lead = got.events[0].t; // "first note is now" should line up the first sounding note
        got.events.forEach(e => e.t -= lead);
        imported = { events: got.events, length: length - lead, barStarts: Array.from({ length: Math.ceil((length - lead) / beats) }, (_, i) => i * beats) };
        if (got.bpm) setBpm(got.bpm);
      } else { imported = null; await addImage(file); $('editor').hidden = false; }
    } catch (e) { problems.push(e.message); }
  }
  rebuild(); describe();
  if (problems.length) say('sheetMsg', problems.join(' '));
}
$('files').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('drop').ondragover = e => { e.preventDefault(); $('drop').classList.add('over'); };
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = e => { e.preventDefault(); $('drop').classList.remove('over'); addFiles(e.dataTransfer.files); };
addEventListener('paste', e => { const f = [...e.clipboardData.files]; if (f.length) addFiles(f); });
$('beats').onchange = () => { rebuild(); describe(); };
for (let k = -7; k <= 7; k++) $('key').add(new Option(k ? `${Math.abs(k)} ${k > 0 ? 'sharp' : 'flat'}${Math.abs(k) > 1 ? 's' : ''}` : 'No sharps/flats', k));
$('key').add(new Option('Auto', ''), 0); $('key').value = '';
$('key').onchange = () => { rebuild(); describe(); };

/* ---------- start-up and install ---------- */
$('load').onclick = () => { audio(); loadVideo(); };
$('link').onkeydown = e => { if (e.key === 'Enter') $('load').click(); };
$('link').value = stored('link', ''); $('bpm').value = bpm; setOffset(offset);
let prompt_ = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt_ = e; $('install').hidden = false; });
$('install').onclick = () => { prompt_.prompt(); $('install').hidden = true; };
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
