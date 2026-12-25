/* Sheet Mixer – optical music reader for clean, printed screenshots. */
(function (root) {
'use strict';
const LETTERS = ['C','D','E','F','G','A','B'];
const SEMI = [0,2,4,5,7,9,11];

function binarize(gray, w, h) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  let total = gray.length, sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = 0, th = 128;
  for (let i = 0; i < 256; i++) {
    wb += hist[i]; if (!wb) continue;
    const wf = total - wb; if (!wf) break;
    sb += i * hist[i];
    const d = sb / wb - (sum - sb) / wf, v = wb * wf * d * d;
    if (v > best) { best = v; th = i; }
  }
  th = Math.min(210, Math.max(th + 20, 120)); // keep thin grey lines
  const b = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) b[i] = gray[i] < th ? 1 : 0;
  return b;
}

function findStaves(b, w, h) {
  // rows containing a long unbroken run are staff-line candidates
  const run = new Int32Array(h);
  for (let y = 0; y < h; y++) {
    let cur = 0, best = 0, gap = 0;
    for (let x = 0; x < w; x++) {
      if (b[y*w+x]) { cur += 1 + gap; gap = 0; if (cur > best) best = cur; }
      else if (cur && gap < 2) gap++; else { cur = 0; gap = 0; }
    }
    run[y] = best;
  }
  let max = 0; for (const r of run) if (r > max) max = r;
  const lines = [];
  for (let y = 0; y < h; y++) {
    if (run[y] < Math.max(w * 0.25, max * 0.5)) continue;
    let y2 = y; while (y2 + 1 < h && run[y2+1] >= Math.max(w * 0.25, max * 0.5)) y2++;
    lines.push({ y: (y + y2) / 2, t: y2 - y + 1 });
    y = y2;
  }
  const staves = [];
  for (let i = 0; i + 4 < lines.length; i++) {
    const g = lines.slice(i, i + 5);
    const d = [1,2,3,4].map(k => g[k].y - g[k-1].y);
    const m = (d[0]+d[1]+d[2]+d[3]) / 4;
    if (m >= 4 && d.every(v => Math.abs(v - m) <= Math.max(1.5, m * 0.18))) {
      let x0 = w, x1 = 0; const y = Math.round(g[2].y);
      for (let x = 0; x < w; x++) if (b[y*w+x]) { x0 = x; break; }
      for (let x = w-1; x >= 0; x--) if (b[y*w+x]) { x1 = x; break; }
      staves.push({ lines: g.map(l => l.y), s: m, t: Math.round(g.reduce((a,l)=>a+l.t,0)/5), x0, x1 });
      i += 4;
    }
  }
  return staves;
}

function removeLines(b, w, h, staves) {
  const c = b.slice();
  for (const st of staves) {
    const lim = st.t + Math.max(1, Math.round(st.s * 0.08));
    const all = st.lines.slice();
    for (let k = 1; k <= 6; k++) all.push(st.lines[0] - k*st.s, st.lines[4] + k*st.s); // ledger lines
    for (const ly of all) {
      for (let x = 0; x < w; x++) {
        let y = -1;
        for (const o of [0,-1,1,-2,2]) { const yy = Math.round(ly)+o; if (yy>=0&&yy<h&&c[yy*w+x]) { y = yy; break; } }
        if (y < 0) continue;
        let a = y, z = y;
        while (a > 0 && c[(a-1)*w+x]) a--;
        while (z < h-1 && c[(z+1)*w+x]) z++;
        if (z - a + 1 <= lim) for (let q = a; q <= z; q++) c[q*w+x] = 0;
      }
    }
  }
  return c;
}

function components(mask, w, x0, y0, x1, y1, val) {
  const W = x1-x0, H = y1-y0, seen = new Uint8Array(W*H), out = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (seen[j*W+i] || mask[(j+y0)*w+i+x0] !== val) continue;
    const st = [j*W+i]; seen[j*W+i] = 1;
    let ax=i, bx=i, ay=j, by=j, n=0, sx=0, sy=0, edge=false;
    while (st.length) {
      const p = st.pop(), px = p % W, py = (p-px)/W; n++; sx+=px; sy+=py;
      if (px<ax) ax=px; if (px>bx) bx=px; if (py<ay) ay=py; if (py>by) by=py;
      if (!px || !py || px===W-1 || py===H-1) edge = true;
      for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const nx=px+dx, ny=py+dy;
        if (nx<0||ny<0||nx>=W||ny>=H) continue;
        const q = ny*W+nx;
        if (!seen[q] && mask[(ny+y0)*w+nx+x0] === val) { seen[q]=1; st.push(q); }
      }
    }
    out.push({ x:ax+x0, y:ay+y0, x2:bx+x0, y2:by+y0, w:bx-ax+1, h:by-ay+1, n, cx:sx/n+x0, cy:sy/n+y0, edge });
  }
  return out;
}

function vrun(c, w, h, x, y) { // vertical run through (x,y)
  if (x<0||x>=w||y<0||y>=h||!c[y*w+x]) return null;
  let a=y, z=y, gap=0;
  while (a>0 && c[(a-1)*w+x]) a--;
  while (z<h-1 && c[(z+1)*w+x]) z++;
  return [a,z];
}

function findStem(c, w, h, hx, hy, S) {
  let best = null;
  for (let dx = Math.round(-S*0.95); dx <= Math.round(S*0.95); dx++) {
    if (Math.abs(dx) < S*0.35) continue;
    const x = Math.round(hx+dx);
    for (let oy = -Math.round(S*0.3); oy <= Math.round(S*0.3); oy++) {
      const r = vrun(c, w, h, x, Math.round(hy+oy));
      if (!r) continue;
      const up = hy - r[0], down = r[1] - hy, len = Math.max(up, down);
      if (len >= S*2.2 && len <= S*9 && (!best || len > best.len + 1)) best = { x, len, up: up > down, tip: up > down ? r[0] : r[1] };
    }
  }
  return best;
}

function countBeams(c, w, h, stem, hy, S) {
  let best = 0;
  for (const side of [-1, 1]) {
    const x = Math.round(stem.x + side * S * 0.45);
    if (x < 0 || x >= w) continue;
    const from = stem.up ? stem.tip - S*0.3 : hy + S*0.8;
    const to   = stem.up ? hy - S*0.8 : stem.tip + S*0.3;
    let n = 0, len = 0;
    for (let y = Math.max(0, Math.round(from)); y <= Math.min(h-1, Math.round(to)); y++) {
      if (c[y*w+x]) len++;
      else { if (len >= S*0.28) n += len > S*1.05 ? 2 : 1; len = 0; }
    }
    if (len >= S*0.28) n += len > S*1.05 ? 2 : 1;
    best = Math.max(best, n);
  }
  return Math.min(best, 3);
}

function filledHeads(c, w, h, st, top, bot, startX) {
  const S = st.s, W = w, mark = new Uint8Array(w*h);
  const rx = S*0.48, ry = S*0.36, off = [];
  for (let j=-Math.ceil(ry); j<=ry; j++) for (let i=-Math.ceil(rx); i<=rx; i++) {
    const u = (i*0.94 + j*-0.34)/rx, v = (i*0.34 + j*0.94)/ry; // tilted ellipse
    if (u*u+v*v <= 1) off.push(j*W+i);
  }
  const need = Math.floor(off.length*0.07);
  const x0 = Math.max(Math.ceil(rx)+1, startX), x1 = Math.min(w-Math.ceil(rx)-2, st.x1);
  for (let y = Math.max(Math.ceil(ry)+1, top); y < Math.min(h-Math.ceil(ry)-1, bot); y++)
    for (let x = x0; x < x1; x++) {
      if (!c[y*W+x]) continue;
      let miss = 0, p = y*W+x;
      for (let k=0;k<off.length;k++) if (!c[p+off[k]] && ++miss > need) break;
      if (miss <= need) mark[p] = 1;
    }
  return components(mark, w, 0, top, w, bot, 1);
}

function analyzeAccidental(c, w, k, S) {
  // count tall vertical strokes inside a symbol
  const cols = [];
  for (let x = k.x; x <= k.x2; x++) {
    let best=0, cur=0, top=0, bt=0, bb=0;
    for (let y = k.y; y <= k.y2+1; y++) {
      if (y<=k.y2 && c[y*w+x]) { if (!cur) top=y; cur++; if (cur>best) {best=cur; bt=top; bb=y;} }
      else cur=0;
    }
    if (best >= k.h*0.6) cols.push({x, bt, bb});
  }
  const strokes = [];
  for (const q of cols) {
    const l = strokes[strokes.length-1];
    if (l && q.x - l.x2 <= 1) { l.x2=q.x; l.bt=Math.min(l.bt,q.bt); l.bb=Math.max(l.bb,q.bb); }
    else strokes.push({x:q.x, x2:q.x, bt:q.bt, bb:q.bb});
  }
  if (strokes.length === 1 && k.h >= S*1.9 && k.w <= S*1.2 && strokes[0].x - k.x < k.w*0.35)
    return { type:-1, y: k.y2 - S*0.55 };                 // flat
  if (strokes.length >= 2 && k.h >= S*2.2 && k.w <= S*1.4) {
    const a = strokes[0], b = strokes[strokes.length-1];
    const natural = b.bt - a.bt > S*0.35 && b.bb - a.bb > S*0.35;
    return { type: natural ? 0 : 1, y: (k.y + k.y2)/2 };
  }
  return null;
}

function diatonic(st, y) { // diatonic index (C4 = 28) of a y position
  const step = Math.round((st.lines[4] - y) / (st.s/2));
  return (st.clef === 'bass' ? 18 : 30) + step; // bottom line G2 / E4
}
function midiOf(d, alter) { return (Math.floor(d/7)+1)*12 + SEMI[((d%7)+7)%7] + alter; }
function yOf(st, d) { return st.lines[4] - (d - (st.clef==='bass'?18:30)) * st.s/2; }

function resize(g, w, h, f) {
  const W = Math.round(w*f), H = Math.round(h*f), o = new Uint8Array(W*H);
  for (let y=0;y<H;y++) { const fy=Math.min(h-1,Math.max(0,(y+0.5)/f-0.5)), y0=fy|0, y1=Math.min(h-1,y0+1), v=fy-y0;
    for (let x=0;x<W;x++) { const fx=Math.min(w-1,Math.max(0,(x+0.5)/f-0.5)), x0=fx|0, x1=Math.min(w-1,x0+1), u=fx-x0;
      o[y*W+x] = (g[y0*w+x0]*(1-u)+g[y0*w+x1]*u)*(1-v) + (g[y1*w+x0]*(1-u)+g[y1*w+x1]*u)*v; } }
  return { g:o, w:W, h:H };
}

function read(gray, w, h) {
  let bin = binarize(gray, w, h);
  let staves = findStaves(bin, w, h);
  let scale = 1;
  if (!staves.length || staves[0].s < 17) {
    scale = staves.length ? 20/staves[0].s : 3;
    scale = Math.min(scale, 3, Math.sqrt(9e6/(w*h)));
    if (scale > 1.05) { const r = resize(gray, w, h, scale); gray=r.g; w=r.w; h=r.h; bin=binarize(gray,w,h); staves=findStaves(bin,w,h); }
    else scale = 1;
  }
  if (!staves.length) return { staves: [], systems: [], notes: [], w, h, scale };
  const clean = removeLines(bin, w, h, staves);

  // systems: two staves joined by a barline/brace form a grand staff
  const systems = [];
  for (let i = 0; i < staves.length; i++) {
    const a = staves[i], b = staves[i+1];
    let joined = false;
    if (b) {
      const y0 = Math.round(a.lines[4]+2), y1 = Math.round(b.lines[0]-2);
      for (let x = Math.max(0, a.x0 - Math.round(a.s*2)); x < a.x1+2 && x < w && !joined; x++) {
        let n = 0; for (let y=y0;y<y1;y++) if (bin[y*w+x] || (x+1<w && bin[y*w+x+1])) n++;
        if (y1>y0 && n >= (y1-y0)*0.97) joined = true;
      }
    }
    if (joined) { systems.push([i, i+1]); i++; } else systems.push([i]);
  }

  const notes = [];
  let keySig = 0;
  staves.forEach((st, si) => {
    const S = st.s;
    const prev = staves[si-1], next = staves[si+1];
    const top = Math.max(0, Math.round(Math.max(st.lines[0]-S*6, prev ? (prev.lines[4]+st.lines[0])/2 - S*0.5 : 0)));
    const bot = Math.min(h, Math.round(Math.min(st.lines[4]+S*6, next ? (st.lines[4]+next.lines[0])/2 + S*0.5 : h)));
    st.top = top; st.bot = bot;
    const comps = components(clean, w, Math.max(0, st.x0), top, Math.min(w, st.x1+1), bot, 1)
      .filter(k => k.n > S*S*0.08).sort((a,b)=>a.x-b.x);

    // ---- clef ----
    const clef = comps.find(k => k.h > S*2 && k.w > S*1.1 && k.x - st.x0 < S*4 && k.y < st.lines[4] && k.y2 > st.lines[0]);
    st.clef = 'treble';
    let headerEnd = st.x0 + S*3.5;
    if (clef) {
      st.clef = (clef.h > S*5 || clef.y2 > st.lines[4] + S*0.6) ? 'treble' : 'bass';
      headerEnd = clef.x2 + (st.clef==='bass' ? S*1.0 : S*0.2);
    } else if (systems.some(sy => sy[1] === si)) st.clef = 'bass';

    // ---- key signature and time signature ----
    let cursor = headerEnd, count = 0, sum = 0, lastX = headerEnd;
    for (const k of comps) {
      if (k.x < headerEnd || k.h < S*1.4) continue;
      if (k.x - lastX > S*1.6) break;
      const a = analyzeAccidental(clean, w, k, S);
      if (!a || !a.type) break;
      // an accidental belonging to the first note has a note head right after it
      const note = comps.some(o => o!==k && o.x > k.x2 && o.x - k.x2 < S*0.9 && Math.abs(o.cy - a.y) < S*3.5 && o.h > S*2.8 && !analyzeAccidental(clean,w,o,S));
      if (note && !count) break;
      count++; sum += a.type; lastX = k.x2; cursor = k.x2 + S*0.2;
    }
    st.key = count ? Math.sign(sum) * count : 0;
    // time signature: two stacked glyphs about 2 spaces tall
    for (const k of comps) {
      if (k.x < cursor || k.x - cursor > S*2.5) continue;
      const mid = st.lines[2];
      const digits = k.w >= S*0.7 && k.w <= S*2.2 && k.h >= S*1.6 &&
        comps.some(o => Math.abs(o.cx-k.cx) < S*0.8 && o.cy < mid && o.h < S*2.4 && o.h > S*1.6) &&
        comps.some(o => Math.abs(o.cx-k.cx) < S*0.8 && o.cy > mid && o.h < S*2.4 && o.h > S*1.6);
      const common = k.h >= S*1.6 && k.h < S*2.6 && k.w > S && Math.abs(k.cy-mid) < S*0.4;
      const stacked = k.h >= S*3.4 && k.h <= S*4.5 && k.w >= S*0.7 && k.w <= S*2.2 && Math.abs((k.y+k.y2)/2-mid) < S*0.4 && k.n > k.w*k.h*0.3;
      if (digits || common || stacked) cursor = Math.max(cursor, k.x2 + S*0.2);
    }
    st.start = Math.round(cursor);

    // ---- barlines ----
    const bars = [];
    const y0 = Math.round(st.lines[0]+1), y1 = Math.round(st.lines[4]-1);
    for (let x = st.start; x <= Math.min(w-1, st.x1+1); x++) {
      let n = 0; for (let y=y0;y<=y1;y++) n += bin[y*w+x];
      if (n < (y1-y0+1)*0.98) continue;
      let thick = false; // a stem has a note head or beam beside it
      for (let y=Math.max(0,Math.round(st.lines[0]-S*2));y<=Math.min(h-1,st.lines[4]+S*2) && !thick;y+=2) {
        if (!clean[y*w+x]) continue;
        let l=0; while (x-l-1>=0 && l<S && clean[y*w+x-l-1]) l++;
        let r=0; while (x+r+1<w && r<S && clean[y*w+x+r+1]) r++;
        if (l > S*0.5 || r > S*0.5) thick = true;
      }
      if (!thick && (!bars.length || x - bars[bars.length-1] > S)) bars.push(x);
    }
    st.bars = bars;

    const mine = [];
    const add = (x, y, o) => {
      if (mine.some(n => Math.abs(n.x-x) < S*0.7 && Math.abs(n.y-y) < S*0.35)) return;
      const d = diatonic(st, y);
      mine.push(Object.assign({ staff: si, x, y: yOf(st, d), d, alter: null, dur: 1, rest: false }, o));
    };

    // ---- rests (found first so their thick parts are not mistaken for heads) ----
    const restBoxes = [];
    const straight = k => { let best=0; for (let x=k.x;x<=k.x2;x++) { let n=0; for (let y=k.y;y<=k.y2;y++) { if (clean[y*w+x]) n++; else n=0; if (n>best) best=n; } } return best; };
    for (const k of comps) {
      if (k.x < st.start || k.y > st.lines[4] || k.y2 < st.lines[0]) continue;
      const fill = k.n/(k.w*k.h);
      const rest = dur => { mine.push({ staff:si, x:k.cx, y:st.lines[2], d:0, alter:null, dur, rest:true }); restBoxes.push(k); };
      if (k.w >= S*0.9 && k.w <= S*1.6 && k.h >= S*0.3 && k.h <= S*0.75 && fill > 0.8) {
        if (Math.abs(k.y - st.lines[1]) < S*0.35) rest(4);
        else if (Math.abs(k.y2 - st.lines[2]) < S*0.35) rest(2);
      } else if (k.h >= S*2.4 && k.h <= S*3.5 && k.w >= S*0.7 && k.w <= S*1.4 && fill < 0.65 && straight(k) < S*2.65 && !comps.some(o => o!==k && o.x > k.x2 && o.x - k.x2 < S*0.8 && o.h > S*0.7)) rest(1);
      else if (k.h >= S*1.4 && k.h < S*2.2 && k.w >= S*0.7 && k.w <= S*1.4 && fill < 0.6 && k.y > st.lines[0]+S*0.5 && straight(k) < S*1.7) rest(0.5);
    }

    // ---- filled note heads ----
    const heads = [];
    for (const k of filledHeads(clean, w, h, st, top, bot, st.start)) {
      if (k.w > S*1.7) continue;
      if (restBoxes.some(r => k.cx >= r.x-1 && k.cx <= r.x2+1 && k.cy >= r.y && k.cy <= r.y2)) continue;
      const count = Math.max(1, Math.round((k.h - 1 + S*0.25) / S));
      for (let i = 0; i < count; i++) {
        const y = count === 1 ? (k.y+k.y2)/2 : k.y + (i+0.5)*k.h/count;
        const stem = findStem(clean, w, h, k.cx, y, S) || findStem(bin, w, h, k.cx, y, S);
        if (stem) heads.push({ x: k.cx, y, stem });
      }
    }
    // a blob on the far end of another head's stem that carries on sideways is a beam, not a head
    const sideways = a => [-1,1].filter(dir => { const x = Math.round(a.x + dir*S*1.25); if (x<0||x>=w) return false;
      let n = 0, best = 0; for (let y=Math.round(a.y-S*0.7); y<=a.y+S*0.7; y++) { if (y>=0&&y<h&&clean[y*w+x]) n++; else n=0; if (n>best) best=n; }
      return best >= S*0.3; }).length;
    heads.forEach(a => a.side = sideways(a));
    const real = heads.filter(a => !(a.side && heads.some(o => o !== a && !o.side && Math.abs(a.x-o.x) < S*1.6 &&
      Math.abs(a.y-o.stem.tip) < S*0.9 && Math.abs(a.y-o.y) > S*2.2)));
    for (const a of real) { // chords share a stem: count beams beyond the outermost head
      const mates = real.filter(o => Math.abs(o.stem.x-a.stem.x) <= 3 && o.stem.up === a.stem.up && Math.abs(o.y-a.y) < S*5);
      const edge = a.stem.up ? Math.min(...mates.map(o=>o.y)) : Math.max(...mates.map(o=>o.y));
      const tip = a.stem.up ? Math.min(...mates.map(o=>o.stem.tip)) : Math.max(...mates.map(o=>o.stem.tip));
      const beams = countBeams(clean, w, h, { x: a.stem.x, up: a.stem.up, tip }, edge, S);
      add(a.x, a.y, { dur: [1,0.5,0.25,0.125][beams], stemX: a.stem.x });
    }

    // ---- hollow note heads (half / whole) ----
    let holes = components(bin, w, st.start, top, Math.min(w, st.x1), bot, 0)
      .filter(k => !k.edge && k.w <= S*1.3 && k.w >= S*0.25 && k.h <= S*0.95 && k.n > S*S*0.04);
    holes.sort((a,b)=>a.y-b.y);
    for (let i=0;i<holes.length;i++) for (let j=i+1;j<holes.length;j++) { // join halves split by a line
      const a=holes[i], b=holes[j];
      if (b.y - a.y2 > 0 && b.y - a.y2 <= st.t+2 && a.x <= b.x2 && b.x <= a.x2 &&
          st.lines.concat([-1,1,2,3,4,5].flatMap(q=>[st.lines[0]-q*S, st.lines[4]+q*S])).some(l => Math.abs(l-(a.y2+b.y)/2) < 2.5) &&
          b.y2 - a.y < S) {
        holes[i] = { x:Math.min(a.x,b.x), y:a.y, x2:Math.max(a.x2,b.x2), y2:b.y2, n:a.n+b.n + Math.min(a.w,b.w)*(b.y-a.y2-1) };
        holes[i].w = holes[i].x2-holes[i].x+1; holes[i].h = holes[i].y2-holes[i].y+1; holes.splice(j,1); break;
      }
    }
    for (const k of holes) {
      const cx = (k.x+k.x2)/2, cy = (k.y+k.y2)/2;
      if (k.w < S*0.4 || k.h < S*0.3 || k.n / (k.w*k.h) > 0.9) continue;
      const ink = (x,y) => x>=0&&x<w&&y>=0&&y<h && bin[Math.round(y)*w+Math.round(x)];
      // the ring must be thick at the sides and close above and below
      const side = dir => { for (let q=1;q<S*0.5;q++) if (ink((dir<0?k.x:k.x2)+dir*q, cy)) return true; return false; };
      if (!side(-1) || !side(1)) continue;
      const stem = findStem(clean, w, h, cx, cy, S) || findStem(bin, w, h, cx, cy, S);
      if (stem) { if (k.w <= S*1.1) add(cx, cy, { dur: 2, stemX: stem.x }); }
      else {
        const thickness = dir => { let x = dir<0 ? k.x-1 : k.x2+1, n = 0; while (ink(x,cy) && n < S) { x+=dir; n++; } return n; };
        const l = thickness(-1), r = thickness(1);
        if (k.w >= S*0.45 && k.w <= S*1.15 && l >= S*0.22 && r >= S*0.22 && l < S*0.8 && r < S*0.8) add(cx, cy, { dur: 4 });
      }
    }

    // ---- accidentals and dots ----
    for (const n of mine) {
      if (n.rest) continue;
      for (const k of comps) {
        if (k.x2 < n.x && n.x - k.x2 < S*2.2 && k.x >= st.start - S*0.2 && k.h >= S*1.8 && k.h <= S*3.6) {
          const a = analyzeAccidental(clean, w, k, S);
          if (a && Math.abs(a.y - n.y) < S*0.4) n.alter = a.type;
        }
        if (k.x > n.x + S*0.6 && k.x - n.x < S*1.9 && k.w >= S*0.2 && k.w <= S*0.6 && k.h >= S*0.2 && k.h <= S*0.6 &&
            Math.abs(k.cy - n.y) < S*0.75 && !n.dot) { n.dot = true; }
      }
    }
    mine.sort((a,b)=>a.x-b.x || b.d-a.d);
    notes.push(...mine);
  });

  // key signature shared across the page (majority of staves that show one)
  const keys = staves.map(s=>s.key).filter(k=>k);
  if (keys.length) keySig = keys.sort((a,b)=>keys.filter(k=>k===b).length-keys.filter(k=>k===a).length)[0];
  return { staves, systems, notes, keySig, w, h, scale };
}

/* Turn recognised pages into timed notes (time measured in quarter notes). */
function timeline(pages, beatsPerBar, keyOverride) {
  const events = []; let t = 0, bar = 0; const barStarts = [];
  for (const pg of pages) {
    const key = keyOverride == null ? pg.keySig : keyOverride;
    for (const sys of pg.systems) {
      const S = pg.staves[sys[0]].s;
      const bars = [...new Set(sys.flatMap(i => pg.staves[i].bars))].sort((a,b)=>a-b)
        .filter((x,i,a)=> !i || x - a[i-1] > S*1.2);
      const edges = [pg.staves[sys[0]].start - S, ...bars];
      const end = Math.max(...sys.map(i=>pg.staves[i].x1));
      if (edges[edges.length-1] < end - S*2) edges.push(end + S);
      for (let m = 0; m+1 < edges.length; m++) {
        const inBar = pg.notes.filter(n => sys.includes(n.staff) && n.x >= edges[m] && n.x < edges[m+1]);
        if (!inBar.length) continue;
        let longest = 0; const local = [];
        for (const si of sys) {
          const list = inBar.filter(n=>n.staff===si).sort((a,b)=>a.x-b.x);
          let pos = 0; const acc = {};
          for (let i = 0; i < list.length; ) {
            const chord = [list[i]]; let j = i+1;
            while (j < list.length && list[j].x - list[i].x < S*1.25) chord.push(list[j++]);
            let step = Infinity;
            const onlyRest = chord.every(n=>n.rest);
            for (const n of chord) {
              let dur = n.dur * (n.dot ? 1.5 : 1);
              if (n.rest && n.dur === 4 && chord.length === 1 && list.length === 1) dur = beatsPerBar;
              step = Math.min(step, dur);
              if (n.rest) continue;
              if (n.alter != null) acc[n.d] = n.alter;
              let alter = acc[n.d];
              if (alter == null) {
                const L = LETTERS[((n.d%7)+7)%7];
                alter = key > 0 ? ('FCGDAEB'.slice(0,key).includes(L)?1:0) : key < 0 ? ('BEADGCF'.slice(0,-key).includes(L)?-1:0) : 0;
              }
              local.push({ t: pos, dur, midi: midiOf(n.d, alter), ref: n });
            }
            pos += step; i = j;
          }
          longest = Math.max(longest, pos);
        }
        // a short first bar is a pickup; every other bar keeps the metre so one miss cannot cause drift
        const len = (bar === 0 && longest < beatsPerBar) ? longest : beatsPerBar;
        barStarts.push(t);
        for (const e of local) if (e.t < len - 1e-6) events.push({ t: t+e.t, dur: Math.min(e.dur, len - e.t), midi: e.midi, ref: e.ref });
        t += len; bar++;
      }
    }
  }
  events.sort((a,b)=>a.t-b.t);
  return { events, barStarts, length: t };
}

root.OMR = { read, timeline, midiOf, diatonic, yOf };
})(typeof module !== 'undefined' ? module.exports : window);
