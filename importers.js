/* Exact import of MIDI and MusicXML (.musicxml / .xml / .mxl). Times are in quarter notes. */
(function () {
'use strict';
function midi(buf) {
  const d = new DataView(buf); let p = 0;
  const str = n => { let s=''; while (n--) s += String.fromCharCode(d.getUint8(p++)); return s; };
  const vl = () => { let v=0, b; do { b=d.getUint8(p++); v=(v<<7)|(b&127); } while (b&128); return v; };
  if (str(4) !== 'MThd') throw new Error('Not a MIDI file');
  p += 4; p += 2; const tracks = d.getUint16(p); p += 2; const div = d.getUint16(p); p += 2;
  if (div & 0x8000) throw new Error('This MIDI timing format is not supported');
  const events = []; let bpm = null;
  for (let t = 0; t < tracks && p < d.byteLength; t++) {
    str(4); const len = d.getUint32(p); p += 4; const end = p + len;
    let tick = 0, status = 0; const open = {};
    while (p < end) {
      tick += vl(); let b = d.getUint8(p);
      if (b & 128) { status = b; p++; } else b = status;
      if (b === 0xFF) { const type = d.getUint8(p++); const n = vl();
        if (type === 0x51 && !bpm) bpm = 60e6 / ((d.getUint8(p)<<16)|(d.getUint8(p+1)<<8)|d.getUint8(p+2)); p += n; }
      else if (b === 0xF0 || b === 0xF7) { const n = vl(); p += n; }
      else {
        const hi = b & 0xF0, ch = b & 15, a = d.getUint8(p++); const v = (hi===0xC0||hi===0xD0) ? 0 : d.getUint8(p++);
        if (ch === 9) continue;
        const k = ch+':'+a;
        if (hi === 0x90 && v) (open[k] = open[k] || []).push(tick);
        else if ((hi === 0x80 || hi === 0x90) && open[k] && open[k].length) {
          const s = open[k].shift(); events.push({ t: s/div, dur: Math.max(0.05,(tick-s)/div), midi: a });
        }
      }
    }
    p = end;
  }
  events.sort((a,b)=>a.t-b.t);
  return { events, bpm };
}

async function unzipScore(buf) {
  const d = new DataView(buf); let e = buf.byteLength - 22;
  while (e >= 0 && d.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Damaged .mxl file');
  let p = d.getUint32(e+16, true);
  for (let i = 0; i < d.getUint16(e+10, true); i++) {
    const method = d.getUint16(p+10,true), size = d.getUint32(p+20,true), n = d.getUint16(p+28,true),
      x = d.getUint16(p+30,true), c = d.getUint16(p+32,true), off = d.getUint32(p+42,true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p+46, n));
    if (!name.startsWith('META-INF') && /\.(xml|musicxml)$/i.test(name)) {
      const start = off + 30 + d.getUint16(off+26,true) + d.getUint16(off+28,true);
      const data = buf.slice(start, start+size);
      if (!method) return new TextDecoder().decode(data);
      return await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    }
    p += 46+n+x+c;
  }
  throw new Error('No score inside the .mxl file');
}

function musicxml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const parts = [...doc.querySelectorAll('score-partwise > part')];
  if (!parts.length) throw new Error('Not a MusicXML score');
  const num = (el, q, def) => { const n = el.querySelector(q); return n ? Number(n.textContent) : def; };
  const events = []; const s = doc.querySelector('sound[tempo]'); const bpm = s ? Number(s.getAttribute('tempo')) : null;
  const measureLists = parts.map(p => [...p.querySelectorAll(':scope > measure')]);
  const divs = parts.map(()=>1), ties = {}; let t0 = 0;
  for (let m = 0; m < Math.max(...measureLists.map(l=>l.length)); m++) {
    let longest = 0;
    measureLists.forEach((list, pi) => {
      const meas = list[m]; if (!meas) return;
      let pos = 0, last = 0;
      for (const el of meas.children) {
        if (el.tagName === 'attributes') divs[pi] = num(el, 'divisions', divs[pi]);
        else if (el.tagName === 'backup') pos -= num(el,'duration',0)/divs[pi];
        else if (el.tagName === 'forward') pos += num(el,'duration',0)/divs[pi];
        else if (el.tagName === 'note') {
          if (el.querySelector('grace')) continue;
          const dur = num(el,'duration',0)/divs[pi], chord = !!el.querySelector('chord');
          const at = chord ? last : pos;
          const step = el.querySelector('pitch > step');
          if (step) {
            const midiNo = (num(el,'pitch > octave',4)+1)*12 + {C:0,D:2,E:4,F:5,G:7,A:9,B:11}[step.textContent] + num(el,'pitch > alter',0);
            const k = pi+':'+midiNo, stop = el.querySelector('tie[type=stop]');
            if (stop && ties[k]) ties[k].dur += dur;
            else { const ev = { t:t0+at, dur, midi:midiNo }; events.push(ev); ties[k] = ev; }
          }
          if (!chord) { last = pos; pos += dur; }
        }
        longest = Math.max(longest, pos);
      }
    });
    t0 += longest;
  }
  events.sort((a,b)=>a.t-b.t);
  return { events, bpm };
}
window.Importers = { midi, musicxml, unzipScore };
})();
