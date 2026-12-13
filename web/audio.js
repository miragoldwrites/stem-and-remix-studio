// Shared audio helpers: context, buffer cache, peaks, WAV encoding, key math.
const AC = new (window.AudioContext || window.webkitAudioContext)();
const MASTER = AC.createGain();
MASTER.gain.value = 0.9;
// Safety limiter: level-matched tracks are boosted, so never let the master clip.
const LIMITER = AC.createDynamicsCompressor();
LIMITER.threshold.value = -1.5; LIMITER.knee.value = 0; LIMITER.ratio.value = 20;
LIMITER.attack.value = 0.002; LIMITER.release.value = 0.12;
MASTER.connect(LIMITER);
// Music bus (decks, stems, remix). Pads and the mic go straight to MASTER so talkover can duck the music.
const MUSIC = AC.createGain();
MUSIC.connect(MASTER);
const DJBUS = AC.createGain(); DJBUS.connect(MUSIC);   // the two decks after the crossfader
const CUEBUS = AC.createGain();                        // headphone cue (outputs 3-4)
const HWOUT = [AC.createGain(), AC.createGain()];      // per-deck outputs for a controller's hardware mixer

// ---- output routing: plain stereo, headphone cue on 3-4, or each deck to its own controller channel
const OUTPUT = (() => {
  let merger = null, mode = 'stereo';
  const splitters = [];
  function stereoTo(node, l, r) {
    const sp = AC.createChannelSplitter(2); node.connect(sp);
    sp.connect(merger, 0, l); sp.connect(merger, 1, r); splitters.push([node, sp]);
  }
  function apply(want) {
    try { LIMITER.disconnect(AC.destination); } catch {}
    splitters.forEach(([n, sp]) => { try { n.disconnect(sp); sp.disconnect(); } catch {} }); splitters.length = 0;
    try { merger?.disconnect(); } catch {}
    merger = null;
    const ch = AC.destination.maxChannelCount || 2;
    mode = want;
    if (want === 'stereo' || ch < 4) {
      mode = 'stereo';
      AC.destination.channelCount = 2; AC.destination.channelInterpretation = 'speakers';
      LIMITER.connect(AC.destination); DJBUS.gain.value = 1;
      return { mode, channels: ch };
    }
    const n = Math.min(ch, 8);
    AC.destination.channelCount = n; AC.destination.channelInterpretation = 'discrete';
    merger = AC.createChannelMerger(n); merger.connect(AC.destination);
    stereoTo(LIMITER, 0, 1);
    if (want === 'cue34') { stereoTo(CUEBUS, 2, 3); DJBUS.gain.value = 1; }
    if (want === 'hardware') { stereoTo(HWOUT[0], 0, 1); stereoTo(HWOUT[1], 2, 3); DJBUS.gain.value = 0; }
    return { mode, channels: ch };
  }
  async function setDevice(id) {
    if (AC.setSinkId) { try { await AC.setSinkId(id || ''); } catch (e) { console.warn('setSinkId', e); } }
    return apply(mode);
  }
  apply('stereo');
  return { apply, setDevice, get mode() { return mode; }, channels: () => AC.destination.maxChannelCount || 2 };
})();

// ---- level matching: each track gets a gain that brings it to about -14 LUFS
let LEVEL_MATCH = true;
function trackGainLin(t) {
  const db = t?.analysis?.gain_db;
  return LEVEL_MATCH && typeof db === 'number' ? Math.pow(10, db / 20) : 1;
}
function setLevelMatch(on) { LEVEL_MATCH = !!on; window.dispatchEvent(new Event('level-changed')); }

const STEM_COLORS = {
  vocals: '#ff5c8a', drums: '#ffb020', bass: '#4cc9f0', other: '#9b5de5',
  guitar: '#00f5a0', piano: '#f9c74f', mix: '#c8c8d0',
};
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

const _bufCache = new Map();
function loadBuffer(url) {
  if (!_bufCache.has(url)) {
    const p = fetch(url).then(r => {
      if (!r.ok) throw new Error(`${r.status} loading audio`);
      return r.arrayBuffer();
    }).then(ab => AC.decodeAudioData(ab));
    p.catch(() => _bufCache.delete(url));
    _bufCache.set(url, p);
  }
  return _bufCache.get(url);
}

const _peakCache = new WeakMap();
function peaks(buffer, n = 1200) {
  const key = n;
  let byN = _peakCache.get(buffer);
  if (!byN) { byN = {}; _peakCache.set(buffer, byN); }
  if (byN[key]) return byN[key];
  const out = new Float32Array(n);
  const chans = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
  const step = Math.max(1, Math.floor(buffer.length / n));
  for (let i = 0; i < n; i++) {
    let m = 0;
    const s = i * step, e = Math.min(buffer.length, s + step);
    for (let j = s; j < e; j += 4) {
      for (const ch of chans) { const v = Math.abs(ch[j]); if (v > m) m = v; }
    }
    out[i] = m;
  }
  byN[key] = out;
  return out;
}

function drawWave(canvas, buffer, color, progress = null, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!buffer) return;
  const p = peaks(buffer, Math.max(200, Math.floor(w)));
  const mid = h / 2;
  const px = progress == null ? -1 : progress * w;
  for (let x = 0; x < w; x++) {
    const v = p[Math.floor(x / w * p.length)] || 0;
    const bh = Math.max(1, v * (h * 0.92));
    g.fillStyle = x < px ? color : (opts.dim || hexA(color, 0.45));
    g.fillRect(x, mid - bh / 2, 1, bh);
  }
  if (opts.beats) {
    g.fillStyle = 'rgba(255,255,255,0.10)';
    for (const [i, t] of opts.beats.entries()) {
      const x = t / buffer.duration * w;
      g.fillRect(x, 0, 1, i % 4 === 0 ? h : h * 0.18);
    }
  }
  if (opts.cues) {
    for (const c of opts.cues) {
      if (c == null) continue;
      const x = c / buffer.duration * w;
      g.fillStyle = '#ffd60a';
      g.fillRect(x, 0, 2, h);
    }
  }
  if (opts.loop) {
    const [a, b] = opts.loop;
    g.fillStyle = 'rgba(0,245,160,0.15)';
    g.fillRect(a / buffer.duration * w, 0, (b - a) / buffer.duration * w, h);
  }
  if (px >= 0) { g.fillStyle = '#fff'; g.fillRect(px, 0, 2, h); }
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}

function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

function encodeWav(buffer) {
  const nCh = buffer.numberOfChannels, sr = buffer.sampleRate, len = buffer.length;
  const data = new DataView(new ArrayBuffer(44 + len * nCh * 2));
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); data.setUint32(4, 36 + len * nCh * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, nCh, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * nCh * 2, true); data.setUint16(32, nCh * 2, true);
  data.setUint16(34, 16, true); ws(36, 'data'); data.setUint32(40, len * nCh * 2, true);
  const chans = [];
  for (let c = 0; c < nCh; c++) chans.push(buffer.getChannelData(c));
  let peak = 0;
  for (const ch of chans) for (let i = 0; i < len; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
  const norm = peak > 0.99 ? 0.99 / peak : 1;
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < nCh; c++) {
    const v = Math.max(-1, Math.min(1, chans[c][i] * norm));
    data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2;
  }
  return new Blob([data], { type: 'audio/wav' });
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// --- key / tempo math ---------------------------------------------------
// Compare keys on their relative-major tonic so Am and C count as the same.
function relMajor(tonic, mode) { return mode === 'minor' ? (tonic + 3) % 12 : tonic; }
function keyShift(src, target) {
  // semitones to move src key onto target key, in [-6, 5]
  const a = relMajor(src.tonic, src.mode), b = relMajor(target.tonic, target.mode);
  return ((b - a + 18) % 12) - 6;
}
function tempoRate(srcBpm, targetBpm) {
  // choose half/double-time interpretation that needs the least stretching
  let best = targetBpm / srcBpm;
  for (const f of [0.5, 2]) {
    const r = targetBpm / (srcBpm * f);
    if (Math.abs(Math.log(r)) < Math.abs(Math.log(best))) best = r;
  }
  return best;
}
function camelotCompatible(a, b) {
  if (!a || !b || a === '?' || b === '?') return null;
  const na = parseInt(a), nb = parseInt(b), la = a.slice(-1), lb = b.slice(-1);
  if (a === b) return 'perfect';
  if (la === lb && (Math.abs(na - nb) === 1 || Math.abs(na - nb) === 11)) return 'good';
  if (na === nb) return 'good';
  return 'clash';
}
function keyOptions() {
  const out = [];
  for (let t = 0; t < 12; t++) out.push({ tonic: t, mode: 'major', label: NOTE_NAMES[t] });
  for (let t = 0; t < 12; t++) out.push({ tonic: t, mode: 'minor', label: NOTE_NAMES[t] + 'm' });
  return out;
}
