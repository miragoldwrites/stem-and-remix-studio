// DJ view: two stem-aware decks with sync, keylock, key shift, EQ, filter, FX, hot cues (+ pad triggers),
// loops/rolls, crossfader, auto-mix and set recording.
window.DJ = (() => {
  const xA = AC.createGain(), xB = AC.createGain();
  xA.connect(DJBUS); xB.connect(DJBUS);
  const recDest = AC.createMediaStreamDestination();
  LIMITER.connect(recDest);
  let workletOK = false;
  FX.loadWorklets().then(() => { workletOK = true; decks.forEach(d => d.attachShifter()); }).catch(() => {});

  const LOOPS = [0.25, 0.5, 1, 4, 8, 16];
  const ZOOM_SECONDS = 8;

  class Deck {
    constructor(idx, root, xgain) {
      this.idx = idx; this.root = root; this.name = 'AB'[idx];
      this.track = null; this.buffers = {}; this.stemGain = {}; this.dry = {}; this.send = {}; this.stemOn = {};
      this.sources = []; this.playing = false; this.anchorPos = 0; this.anchorTime = 0;
      this.fader = 0; this.range = 0.08; this.bend = 0; this.cue = 0; this.hot = Array(8).fill(null); this.hotPad = Array(8).fill(null);
      this.loop = null; this.duration = 0; this.keylock = true; this.semis = 0; this._lastPos = 0;
      this.autoGain = true; this.cueOn = false; this.faderV = 1; this.scratching = false;
      this.fxType = 'echo'; this.fxBeats = 0.75; this.fxWet = 0.5; this.fxOn = false; this.fxTarget = 'all';
      this.sum = AC.createGain();
      this.fxIn = AC.createGain(); this.fxWetG = AC.createGain(); this.fxWetG.gain.value = 0; this.fxWetG.connect(this.sum);
      this.pre = AC.createGain(); this.sum.connect(this.pre);
      this.low = AC.createBiquadFilter(); this.low.type = 'lowshelf'; this.low.frequency.value = 220;
      this.mid = AC.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.frequency.value = 1000; this.mid.Q.value = 0.8;
      this.high = AC.createBiquadFilter(); this.high.type = 'highshelf'; this.high.frequency.value = 4000;
      this.filt = AC.createBiquadFilter(); this.filt.type = 'allpass';
      this.chan = AC.createGain(); this.chan.gain.value = 1;          // trim
      this.fade = AC.createGain();                                     // channel fader
      this.cueSend = AC.createGain(); this.cueSend.gain.value = 0;     // headphone cue (pre-fader)
      this.pre.connect(this.low); this.low.connect(this.mid); this.mid.connect(this.high);
      this.high.connect(this.filt); this.filt.connect(this.chan); this.chan.connect(this.fade); this.fade.connect(xgain);
      this.chan.connect(this.cueSend); this.cueSend.connect(CUEBUS);
      this.chan.connect(HWOUT[idx]);
      this.buildFx();
      this.render();
    }
    get bpm() { return this.track?.analysis?.bpm || 0; }
    get rate() { return 1 + this.fader * this.range + this.bend; }
    get effBpm() { return this.bpm * this.rate; }
    get beatLen() { return 60 / this.bpm; }
    attachShifter() {
      if (this.shifter || !workletOK) return;
      this.shifter = new AudioWorkletNode(AC, 'pitch-shifter', { outputChannelCount: [2] });
      this.pre.disconnect(); this.pre.connect(this.shifter); this.shifter.connect(this.low);
      this.updatePitch();
    }
    updatePitch() {
      if (!this.shifter) return;
      const ratio = Math.pow(2, this.semis / 12) / (this.keylock ? this.rate : 1);
      this.shifter.parameters.get('ratio').setTargetAtTime(ratio, AC.currentTime, 0.02);
    }
    pos() {
      if (!this.playing) return this.anchorPos;
      let p = this.anchorPos + (AC.currentTime - this.anchorTime) * this.rate;
      if (this.loop && p >= this.loop[1]) { const [a, b] = this.loop; p = a + ((p - a) % (b - a)); }
      return p;
    }
    reanchor() { this.anchorPos = this.pos(); this.anchorTime = AC.currentTime; }

    async load(id) {
      const t = trackById(id); if (!t) return;
      this.stop();
      this.track = t; this.loop = null; this.hotPad = Array(8).fill(null); this.semis = 0;
      this.hot = Array.from({ length: 8 }, (_, i) => (t.cues || [])[i] ?? null);   // hot cues saved with the track
      this.cue = t.analysis.first_beat || 0; this.anchorPos = this.cue;
      $('.d-title', this.root).textContent = `Loading ${t.title}…`;
      const names = stemNames(t).length ? stemNames(t) : ['mix'];
      Object.values(this.stemGain).forEach(g => g.disconnect());
      this.buffers = {}; this.stemGain = {}; this.dry = {}; this.send = {}; this.stemOn = {};
      this.duration = 0;
      names.forEach(n => { this.buffers[n] = null; });   // keep stem order stable
      await Promise.all(names.map(async n => {
        this.buffers[n] = await loadBuffer(stemUrl(t, n));
        const g = AC.createGain(), dry = AC.createGain(), send = AC.createGain();
        g.connect(dry); dry.connect(this.sum); g.connect(send); send.connect(this.fxIn); send.gain.value = 0;
        this.stemGain[n] = g; this.dry[n] = dry; this.send[n] = send; this.stemOn[n] = true;
      }));
      this.duration = Math.max(...Object.values(this.buffers).map(b => b.duration));
      this.fxTarget = 'all';
      this.render(); this.applyFx(); this.updatePitch(); this.applyAutoGain();
      updateKeyMatch();
    }
    applyAutoGain() { this.pre.gain.setTargetAtTime(this.autoGain ? trackGainLin(this.track) : 1, AC.currentTime, 0.03); this.ui(); }

    // ---- controller hooks (values 0..1 unless noted)
    setTempo01(v) { this.fader = Math.max(-1, Math.min(1, v * 2 - 1)); this.setRate(); }
    setTrim01(v) { this.chan.gain.value = v <= 0.5 ? v * 2 : 1 + (v - 0.5); const el = $('.d-gain', this.root); if (el) el.value = this.chan.gain.value; }
    setEQ01(band, v) { const x = v * 2 - 1; this.setEQ(band, Math.abs(x) < 0.02 ? 0 : x); const el = $(`.d-eq[data-b="${band}"]`, this.root); if (el) el.value = x; }
    setFilter01(v) { const x = v * 2 - 1; this.setFilter(x); const el = $('.d-filter', this.root); if (el) el.value = x; }
    setFader01(v) { this.faderV = v; this.fade.gain.setTargetAtTime(v * v, AC.currentTime, 0.01); const el = $(`#fader${this.name}`); if (el) el.value = v; }
    toggleCueOut() { this.cueOn = !this.cueOn; this.cueSend.gain.setTargetAtTime(this.cueOn ? 1 : 0, AC.currentTime, 0.01); this.ui(); }
    toggleKeylock() { this.keylock = !this.keylock; this.updatePitch(); this.ui(); updateKeyMatch(); }
    toggleFx() { this.fxOn = !this.fxOn; this.applyFx(); this.ui(); }
    setFxWet01(v) { this.fxWet = v; this.applyFx(); const el = $('.d-fxwet', this.root); if (el) el.value = v; }
    loopScale(f) {
      if (!this.loop) return this.setLoop(f > 1 ? 4 : 1);
      const beats = Math.max(0.25, Math.min(32, this.loop.beats * f));
      const start = this.loop[0]; this.reanchor();
      this.loop = [start, start + beats * this.beatLen]; this.loop.beats = beats;
      this.sources.forEach(s => { s.loopEnd = this.loop[1]; });
      this.ui();
    }
    jogTouch(on) {
      if (!this.track) return;
      if (on) { this.scratching = true; this.scratchResume = this.playing; if (this.playing) this.pause(); }
      else { this.scratching = false; if (this.scratchResume) this.play(); this.scratchResume = false; }
    }
    jog(delta, sens = 1) {
      if (!this.track) return;
      if (this.scratching) {
        const dp = delta * 0.0045 * sens, from = this.anchorPos, to = Math.max(0, Math.min(this.duration - 0.05, from + dp));
        this.anchorPos = to; this.grain(from, to);
      } else if (this.playing) {
        this.bend = Math.max(-0.12, Math.min(0.12, delta * 0.004 * sens)); this.setRate();
        clearTimeout(this._bendT); this._bendT = setTimeout(() => { this.bend = 0; this.setRate(); }, 110);
      } else {
        this.anchorPos = Math.max(0, Math.min(this.duration - 0.05, this.anchorPos + delta * 0.01 * sens));
      }
    }
    grain(from, to) {
      // a short slice of audio in the direction the platter moved (basic scratch sound)
      const span = Math.abs(to - from); if (span < 0.002) return;
      const fwd = to > from, now = AC.currentTime, rate = Math.max(0.3, Math.min(3, span / 0.03));
      for (const [n, b] of Object.entries(this.buffers)) {
        const buf = fwd ? b : FX.reverseBuffer(AC, b);
        const s = AC.createBufferSource(), g = AC.createGain(); s.buffer = buf; s.playbackRate.value = rate;
        const off = fwd ? from : b.duration - from;
        g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(1, now + 0.004);
        g.gain.setValueAtTime(1, now + span / rate - 0.004); g.gain.linearRampToValueAtTime(0, now + span / rate);
        s.connect(g); g.connect(this.stemGain[n]); s.start(now, Math.max(0, off), span);
      }
    }

    startSources(at) {
      const when = AC.currentTime + 0.03;
      this.sources = Object.entries(this.buffers).map(([n, b]) => {
        const s = AC.createBufferSource(); s.buffer = b; s.playbackRate.value = this.rate;
        if (this.loop) { s.loop = true; s.loopStart = this.loop[0]; s.loopEnd = this.loop[1]; }
        s.connect(this.stemGain[n]); s.start(when, Math.max(0, at)); return s;
      });
      this.anchorPos = at; this.anchorTime = when;
    }
    stopSources() { this.sources.forEach(s => { try { s.stop(); } catch {} }); this.sources = []; }
    play() {
      if (!this.track || this.playing) return;
      AC.resume();
      if (this.anchorPos >= this.duration) this.anchorPos = 0;
      this.startSources(this.anchorPos); this.playing = true; this._lastPos = this.anchorPos; this.ui();
    }
    pause() { if (!this.playing) return; this.reanchor(); this.stopSources(); this.playing = false; this.ui(); }
    stop() { this.pause(); }
    toggle() { this.playing ? this.pause() : this.play(); }
    seek(t) {
      t = Math.max(0, Math.min(this.duration - 0.01, t));
      if (this.loop && (t < this.loop[0] || t >= this.loop[1])) this.setLoop(null);
      if (this.playing) { this.stopSources(); this.startSources(t); } else this.anchorPos = t;
      this._lastPos = t;
    }
    quantize(t) {
      if (!this.bpm) return t;
      const fb = this.track.analysis.first_beat, bl = this.beatLen;
      return fb + Math.round((t - fb) / bl) * bl;
    }
    nextBeat(div) {
      if (!this.playing || !this.bpm) return null;
      const fb = this.track.analysis.first_beat, bl = this.beatLen * div, p = this.pos();
      const nextPos = fb + Math.ceil((p - fb) / bl + 1e-4) * bl;
      return AC.currentTime + (nextPos - p) / this.rate;
    }
    setRate() {
      this.reanchor();
      for (const s of this.sources) s.playbackRate.setTargetAtTime(this.rate, AC.currentTime, 0.01);
      this.updatePitch(); this.retimeFx(); this.ui();
      if (this.track) updateKeyMatch();
    }
    cuePress() {
      if (this.playing) { this.pause(); this.anchorPos = this.cue; }
      else { this.cue = this.quantize(this.pos()); this.anchorPos = this.cue; }
      this.ui();
    }
    hotCue(i, clear, attach) {
      if (!this.track) return;
      if (attach) {
        const v = prompt(`Fire which pad (1-16) when deck ${this.name} passes cue ${i + 1}? (0 = none)`, this.hotPad[i] != null ? this.hotPad[i] + 1 : '1');
        if (v == null) return;
        const n = parseInt(v); this.hotPad[i] = n >= 1 && n <= 16 ? n - 1 : null;
        if (this.hot[i] == null) this.hot[i] = this.quantize(this.pos());
        toast(this.hotPad[i] != null ? `Cue ${i + 1} will fire pad ${n} (${window.Sampler?.padName(n - 1) || 'empty'})` : 'Pad trigger removed');
      } else if (clear) { this.hot[i] = null; this.hotPad[i] = null; }
      else if (this.hot[i] == null) this.hot[i] = this.quantize(this.pos());
      else { this.seek(this.hot[i]); this.ui(); return; }
      this.ui(); this.saveCues();
    }
    saveCues() {
      if (!this.track) return;
      const t = this.track, cues = this.hot.slice();
      t.cues = cues;
      clearTimeout(this._cueT);
      this._cueT = setTimeout(() => fetch(`/api/tracks/${t.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cues }) }), 400);
    }
    setLoop(beats) {
      if (beats == null || (this.loop && this.loop.beats === beats)) {
        if (this.loop) { this.reanchor(); this.loop = null; this.sources.forEach(s => { s.loop = false; }); }
      } else {
        const p = this.pos(), fb = this.track.analysis.first_beat, bl = this.beatLen, unit = Math.min(1, beats) * bl;
        const start = fb + Math.floor((p - fb) / unit + 1e-6) * unit;
        this.reanchor();
        this.loop = [start, start + beats * bl]; this.loop.beats = beats;
        this.sources.forEach(s => { s.loopStart = this.loop[0]; s.loopEnd = this.loop[1]; s.loop = true; });
      }
      this.ui();
    }
    sync(other) {
      if (!this.track || !other.track) return toast('Load both decks first');
      const target = other.effBpm;
      let m = 1;
      for (const c of [0.5, 2]) if (Math.abs(target / (this.bpm * c) - 1) < Math.abs(target / (this.bpm * m) - 1)) m = c;
      const needed = target / (this.bpm * m) - 1;
      if (Math.abs(needed) > this.range) this.range = Math.abs(needed) > 0.16 ? 0.5 : 0.16;
      this.fader = Math.max(-1, Math.min(1, needed / this.range)); this.bend = 0;
      $('.d-range', this.root).value = String(this.range);
      this.setRate();
      if (this.playing && other.playing) {
        const myBeat = 60 / (this.bpm * m), otherBeat = other.beatLen;
        const ph = (d, bl) => (((d.pos() - d.track.analysis.first_beat) / bl) % 1 + 1) % 1;
        let delta = ph(other, otherBeat) - ph(this, myBeat);
        if (delta > 0.5) delta -= 1;
        if (delta < -0.5) delta += 1;
        this.seek(this.pos() + delta * myBeat);
      }
      toast(`Deck ${this.name} synced to ${target.toFixed(1)} BPM`);
    }
    matchKey(other) {
      const a = this.track?.analysis, b = other.track?.analysis;
      if (!a || !b) return toast('Load both decks first');
      const target = { tonic: (b.tonic + effShift(other) + 120) % 12, mode: b.mode };
      this.semis = keyShift(a, target); if (!this.keylock) { this.keylock = true; }
      this.updatePitch(); this.ui(); updateKeyMatch();
      toast(`Deck ${this.name} shifted ${this.semis > 0 ? '+' : ''}${this.semis} semitones to match`);
    }
    setEQ(band, v) { this[band].gain.value = v <= 0 ? v * 26 : v * 8; }
    setFilter(v) {
      if (Math.abs(v) < 0.03) { this.filt.type = 'allpass'; return; }
      if (v < 0) { this.filt.type = 'lowpass'; this.filt.frequency.value = 20000 * Math.pow(0.006, -v); }
      else { this.filt.type = 'highpass'; this.filt.frequency.value = 20 * Math.pow(500, v); }
      this.filt.Q.value = 1.2;
    }
    toggleStem(n) {
      this.stemOn[n] = !this.stemOn[n];
      this.stemGain[n].gain.setTargetAtTime(this.stemOn[n] ? 1 : 0, AC.currentTime, 0.02);
      this.ui();
    }
    // ---- FX
    buildFx() {
      try { this.fx?.stop(); this.fx?.output.disconnect(); this.fxIn.disconnect(); } catch {}
      this.fx = FX.deckFx(AC, this.fxType);
      this.fxIn.connect(this.fx.input); this.fx.output.connect(this.fxWetG);
      this.retimeFx(); this.applyFx();
    }
    retimeFx() { if (this.fx) this.fx.set(this.bpm ? 60 / this.effBpm : 0.5, this.fxBeats); }
    applyFx() {
      const on = this.fxOn, insert = this.fx.kind === 'insert', t = AC.currentTime;
      for (const n of Object.keys(this.dry)) {
        const targeted = this.fxTarget === 'all' || this.fxTarget === n;
        this.send[n].gain.setTargetAtTime(on && targeted ? 1 : 0, t, 0.02);
        this.dry[n].gain.setTargetAtTime(on && targeted && insert ? 1 - this.fxWet : 1, t, 0.02);
      }
      this.fxWetG.gain.setTargetAtTime(on ? this.fxWet : 0, t, 0.02);
    }

    render() {
      const t = this.track, a = t?.analysis;
      const stems = Object.keys(this.buffers);
      this.root.innerHTML = `
        <div class="d-head"><span class="d-letter">${this.name}</span><select class="d-load"></select></div>
        <div class="d-title">${t ? esc(t.title) : 'Empty deck — pick a track'}</div>
        <div class="d-readout">
          <span class="d-time mono">0:00</span>
          <span class="d-bpm mono">${a ? a.bpm.toFixed(1) : '--'} BPM</span>
          <span class="badge d-key">--</span>
        </div>
        <canvas class="d-zoom"></canvas>
        <canvas class="d-over"></canvas>
        <div class="d-stems">${stems.map(n => `<button class="btn xs stemtog on" data-stem="${n}" style="--c:${STEM_COLORS[n]}">${n === 'mix' ? 'MIX' : n.slice(0, 3).toUpperCase()}</button>`).join('')}</div>
        <div class="d-row">
          <button class="btn d-cue">CUE</button>
          <button class="btn primary d-play">▶</button>
          <button class="btn d-sync">SYNC</button>
          <button class="btn xs d-nudge" data-d="-1" title="Nudge slower">◀</button><button class="btn xs d-nudge" data-d="1" title="Nudge faster">▶</button>
        </div>
        <div class="d-row hot">${[0, 1, 2, 3, 4, 5, 6, 7].map(i => `<button class="btn xs d-hot" data-i="${i}" title="Click: set/jump · Shift-click: clear · Alt/Option-click: fire a pad here">${i + 1}</button>`).join('')}
          <span class="sep"></span>${LOOPS.map(b => `<button class="btn xs d-loop" data-b="${b}">${b === 0.25 ? '¼' : b === 0.5 ? '½' : b}</button>`).join('')}<span class="small dim">loop/roll</span></div>
        <div class="d-row">
          <button class="btn xs d-keylock tog2 ${this.keylock ? 'on' : ''}" title="Keep the key when changing tempo">🔒 KEYLOCK</button>
          <span class="small dim">KEY</span>
          <button class="btn xs d-semi" data-d="-1">−</button><span class="d-semis mono">0</span><button class="btn xs d-semi" data-d="1">+</button>
          <button class="btn xs d-matchkey" title="Shift this deck's key to match the other deck">MATCH KEY</button>
          <button class="btn xs d-autogain tog2 ${this.autoGain ? 'on' : ''}" title="Play this track at the same loudness as the others">AUTO GAIN</button>
          <button class="btn xs d-pfl tog2 ${this.cueOn ? 'on' : ''}" title="Headphone cue (needs outputs 3-4, see Controller)">🎧</button>
        </div>
        <div class="d-fx">
          <select class="d-fxtype">${Object.entries(FX.DECK_FX).map(([k, v]) => `<option value="${k}" ${k === this.fxType ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
          <select class="d-fxbeats" title="Beat timing">${[[0.25, '¼'], [0.5, '½'], [0.75, '¾'], [1, '1'], [2, '2'], [4, '4']].map(([v, l]) => `<option value="${v}" ${v === this.fxBeats ? 'selected' : ''}>${l} beat</option>`).join('')}</select>
          <select class="d-fxtarget" title="Apply to">${['all', ...stems.filter(s => s !== 'mix')].map(s => `<option value="${s}" ${s === this.fxTarget ? 'selected' : ''}>${s === 'all' ? 'whole deck' : s}</option>`).join('')}</select>
          <input type="range" class="d-fxwet" min="0" max="1" step="0.01" value="${this.fxWet}" title="Amount">
          <button class="btn xs d-fxon tog2 ${this.fxOn ? 'on' : ''}">FX</button>
        </div>
        <div class="d-knobs">
          ${['high', 'mid', 'low'].map(b => `<label>${b.toUpperCase()}<input type="range" class="d-eq" data-b="${b}" min="-1" max="1" step="0.01" value="0"></label>`).join('')}
          <label>FILTER<input type="range" class="d-filter" min="-1" max="1" step="0.01" value="0"></label>
          <label>GAIN<input type="range" class="d-gain" min="0" max="1.4" step="0.01" value="${this.chan.gain.value}"></label>
        </div>
        <div class="d-tempo">
          <label>TEMPO <span class="d-pct mono">0.0%</span></label>
          <input type="range" class="d-fader" min="-1" max="1" step="0.001" value="${this.fader}">
          <select class="d-range"><option value="0.08">±8%</option><option value="0.16">±16%</option><option value="0.5">±50%</option></select>
          <button class="btn xs d-reset">0</button>
        </div>`;
      $('.d-range', this.root).value = String(this.range);
      fillTrackSelect($('.d-load', this.root), 'Load track…');
      if (t) $('.d-load', this.root).value = t.id;
      this.bind(); this.ui();
    }
    bind() {
      const r = this.root, other = () => decks[1 - this.idx];
      $('.d-load', r).onchange = e => e.target.value && this.load(e.target.value);
      $('.d-play', r).onclick = () => this.toggle();
      $('.d-cue', r).onclick = () => this.cuePress();
      $('.d-sync', r).onclick = () => this.sync(other());
      $$('.d-hot', r).forEach(b => b.onclick = e => this.hotCue(+b.dataset.i, e.shiftKey, e.altKey));
      $$('.d-loop', r).forEach(b => b.onclick = () => this.track && this.setLoop(+b.dataset.b));
      $$('.stemtog', r).forEach(b => b.onclick = () => this.toggleStem(b.dataset.stem));
      $('.d-keylock', r).onclick = () => { this.keylock = !this.keylock; this.updatePitch(); this.ui(); updateKeyMatch(); };
      $$('.d-semi', r).forEach(b => b.onclick = () => { this.semis = Math.max(-6, Math.min(6, this.semis + +b.dataset.d)); this.updatePitch(); this.ui(); updateKeyMatch(); });
      $('.d-matchkey', r).onclick = () => this.matchKey(other());
      $('.d-autogain', r).onclick = () => { this.autoGain = !this.autoGain; this.applyAutoGain(); };
      $('.d-pfl', r).onclick = () => this.toggleCueOut();
      $('.d-fxtype', r).onchange = e => { this.fxType = e.target.value; this.buildFx(); };
      $('.d-fxbeats', r).onchange = e => { this.fxBeats = +e.target.value; this.retimeFx(); };
      $('.d-fxtarget', r).onchange = e => { this.fxTarget = e.target.value; this.applyFx(); };
      $('.d-fxwet', r).oninput = e => { this.fxWet = +e.target.value; this.applyFx(); };
      $('.d-fxon', r).onclick = () => { this.fxOn = !this.fxOn; this.applyFx(); this.ui(); };
      $$('.d-eq', r).forEach(i => { i.oninput = () => this.setEQ(i.dataset.b, +i.value); i.ondblclick = () => { i.value = 0; this.setEQ(i.dataset.b, 0); }; });
      const f = $('.d-filter', r); f.oninput = () => this.setFilter(+f.value); f.ondblclick = () => { f.value = 0; this.setFilter(0); };
      $('.d-gain', r).oninput = e => { this.chan.gain.value = +e.target.value; };
      $('.d-fader', r).oninput = e => { this.fader = +e.target.value; this.setRate(); };
      $('.d-range', r).onchange = e => { const old = this.fader * this.range; this.range = +e.target.value; this.fader = Math.max(-1, Math.min(1, old / this.range)); this.setRate(); };
      $('.d-reset', r).onclick = () => { this.fader = 0; this.setRate(); };
      $$('.d-nudge', r).forEach(b => {
        const on = () => { this.bend = 0.04 * +b.dataset.d; this.setRate(); };
        const off = () => { if (this.bend) { this.bend = 0; this.setRate(); } };
        b.onpointerdown = on; b.onpointerup = off; b.onpointerleave = off;
      });
      const seekCanvas = (cv, mapper) => cv.addEventListener('pointerdown', e => {
        if (!this.track) return; const rc = cv.getBoundingClientRect(); this.seek(mapper((e.clientX - rc.left) / rc.width));
      });
      seekCanvas($('.d-over', r), x => x * this.duration);
      seekCanvas($('.d-zoom', r), x => this.pos() + (x - 0.5) * ZOOM_SECONDS);
    }
    ui() {
      const r = this.root; if (!$('.d-play', r)) return;
      $('.d-play', r).textContent = this.playing ? '❚❚' : '▶';
      $('.d-play', r).classList.toggle('live', this.playing);
      $('.d-fader', r).value = this.fader;
      $('.d-pct', r).textContent = `${((this.rate - 1) * 100).toFixed(1)}%`;
      $('.d-bpm', r).textContent = this.bpm ? `${this.effBpm.toFixed(1)} BPM` : '-- BPM';
      $('.d-semis', r).textContent = (this.semis > 0 ? '+' : '') + this.semis;
      $('.d-keylock', r).classList.toggle('on', this.keylock);
      $('.d-fxon', r).classList.toggle('on', this.fxOn);
      $('.d-autogain', r).classList.toggle('on', this.autoGain);
      $('.d-pfl', r).classList.toggle('on', this.cueOn);
      $('.d-autogain', r).title = this.track ? `Auto gain ${this.track.analysis?.gain_db > 0 ? '+' : ''}${this.track.analysis?.gain_db ?? 0} dB` : 'Auto gain';
      if (this.track?.analysis) $('.d-key', r).textContent = `${keyName(this)} · ${effCamelot(this)}`;
      $$('.d-hot', r).forEach(b => { const i = +b.dataset.i; b.classList.toggle('set', this.hot[i] != null); b.textContent = (i + 1) + (this.hotPad[i] != null ? '•' : ''); });
      $$('.d-loop', r).forEach(b => b.classList.toggle('on', this.loop?.beats === +b.dataset.b));
      $$('.stemtog', r).forEach(b => b.classList.toggle('on', !!this.stemOn[b.dataset.stem]));
    }
    draw() {
      if (!this.track || !this.duration) return;
      const r = this.root, p = this.pos();
      if (this.playing && !this.loop && p >= this.duration) { this.pause(); this.anchorPos = 0; }
      this.checkCuePads(p);
      const first = Object.values(this.buffers)[0];
      drawWave($('.d-over', r), first, '#5a6cff', p / this.duration, { cues: [this.cue, ...this.hot], loop: this.loop });
      drawZoom($('.d-zoom', r), this, p);
      $('.d-time', r).textContent = `${fmtTime(p)} / -${fmtTime(this.duration - p)}`;
    }
    checkCuePads(p) {
      // pads attached to hot cues fire when playback crosses them
      if (this.playing && p > this._lastPos && p - this._lastPos < 0.5) {
        this.hot.forEach((c, i) => { if (c != null && this.hotPad[i] != null && this._lastPos < c && p >= c) window.Sampler?.trigger(this.hotPad[i]); });
      }
      this._lastPos = p;
    }
  }

  // effective key after key shift (and the pitch change from tempo when keylock is off)
  function effShift(d) { return d.semis + (d.keylock ? 0 : Math.round(12 * Math.log2(d.rate))); }
  function keyName(d) {
    const a = d.track.analysis, t = (a.tonic + effShift(d) + 120) % 12;
    return NOTE_NAMES[t] + (a.mode === 'minor' ? 'm' : '');
  }
  function effCamelot(d) {
    const a = d.track.analysis, t = (a.tonic + effShift(d) + 120) % 12;
    const maj = { 0: 8, 7: 9, 2: 10, 9: 11, 4: 12, 11: 1, 6: 2, 1: 3, 8: 4, 3: 5, 10: 6, 5: 7 };
    return a.mode === 'minor' ? `${maj[(t + 3) % 12]}A` : `${maj[t]}B`;
  }

  function drawZoom(cv, d, p) {
    const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const t0 = p - ZOOM_SECONDS / 2, sx = w / ZOOM_SECONDS, mid = h / 2;
    g.globalCompositeOperation = 'lighter';
    for (const [n, b] of Object.entries(d.buffers)) {
      if (!d.stemOn[n]) continue;
      const pk = peaks(b, Math.ceil(b.duration * 60));
      g.fillStyle = hexA(STEM_COLORS[n], 0.55);
      for (let x = 0; x < w; x++) {
        const t = t0 + x / sx; if (t < 0 || t > b.duration) continue;
        const v = pk[Math.floor(t / b.duration * pk.length)] || 0, bh = v * h * 0.95;
        g.fillRect(x, mid - bh / 2, 1, bh);
      }
    }
    g.globalCompositeOperation = 'source-over';
    if (d.bpm) {
      const fb = d.track.analysis.first_beat, bl = d.beatLen;
      for (let k = Math.ceil((t0 - fb) / bl); fb + k * bl < t0 + ZOOM_SECONDS; k++) {
        const x = (fb + k * bl - t0) * sx;
        g.fillStyle = k % 4 === 0 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.15)';
        g.fillRect(x, 0, 1, k % 4 === 0 ? h : 8);
      }
    }
    if (d.loop) { g.fillStyle = 'rgba(0,245,160,0.15)'; g.fillRect((d.loop[0] - t0) * sx, 0, (d.loop[1] - d.loop[0]) * sx, h); }
    g.fillStyle = '#ffd60a';
    for (const c of [d.cue, ...d.hot]) if (c != null) g.fillRect((c - t0) * sx, 0, 2, h);
    g.fillStyle = '#ff3b3b'; g.fillRect(w / 2 - 1, 0, 2, h);
  }

  const decks = [];
  decks.push(new Deck(0, $('#deckA'), xA));
  decks.push(new Deck(1, $('#deckB'), xB));

  $('#faderA').addEventListener('input', e => decks[0].setFader01(+e.target.value));
  $('#faderB').addEventListener('input', e => decks[1].setFader01(+e.target.value));
  window.addEventListener('level-changed', () => decks.forEach(d => d.applyAutoGain()));

  // ---- track browser (for the controller's browse knob + load buttons)
  let browseIdx = 0;
  function browseList() { return readyTracks(); }
  function showBrowse() {
    const l = browseList(); if (!l.length) { $('#browseSel').textContent = '—'; return; }
    browseIdx = (browseIdx + l.length) % l.length;
    const t = l[browseIdx], a = t.analysis || {};
    $('#browseSel').innerHTML = `<b>${esc(t.title)}</b><br><span class="dim small">${a.bpm?.toFixed(1)} BPM · ${esc(a.key || '')} · ${esc(a.camelot || '')}</span>`;
  }
  onTracks(showBrowse);

  function setX(v) { xA.gain.value = Math.cos(v * Math.PI / 2); xB.gain.value = Math.sin(v * Math.PI / 2); }
  $('#xfader').addEventListener('input', e => { mixing = null; setX(+e.target.value); }); setX(0.5);

  function master() {
    const x = +$('#xfader').value;
    const [a, b] = decks;
    if (a.playing && b.playing) return x <= 0.5 ? a : b;
    return a.playing ? a : b.playing ? b : null;
  }

  function updateKeyMatch() {
    const [a, b] = decks;
    const el = $('#keyMatch');
    if (!a.track || !b.track) { el.innerHTML = '<span class="dim">Load both decks to check key match</span>'; return; }
    const ca = effCamelot(a), cb = effCamelot(b), c = camelotCompatible(ca, cb);
    const label = { perfect: 'Same key — perfect', good: 'Harmonic match', clash: 'Keys clash — try MATCH KEY' }[c] || '';
    el.innerHTML = `<span class="km ${c}">${ca} ↔ ${cb}</span><div class="small">${label}</div>`;
    decks.forEach(d => d.ui());
  }

  // auto-mix: start/sync the other deck if needed and glide the crossfader over N bars
  let mixing = null;
  function mixTo(toIdx, bars) {
    const to = decks[toIdx], from = decks[1 - toIdx];
    const secs = bars * 4 * 60 / (from.effBpm || to.effBpm || 120);
    mixing = { t0: AC.currentTime, secs, startX: +$('#xfader').value, endX: toIdx === 1 ? 1 : 0 };
    return secs;
  }
  $('#autoMix').onclick = () => {
    const x = +$('#xfader').value, from = x <= 0.5 ? decks[0] : decks[1], to = decks[1 - from.idx];
    if (!to.track) return toast(`Load a track on deck ${to.name} first`);
    if (!to.playing) { to.play(); setTimeout(() => from.playing && to.sync(from), 80); }
    const bars = +$('#autoBars').value, secs = bars * 4 * 60 / (from.effBpm || 120);
    mixing = { t0: AC.currentTime, secs, startX: x, endX: to.idx === 1 ? 1 : 0 };
    toast(`Mixing into deck ${to.name} over ${bars} bars`);
  };

  onTracks(() => decks.forEach(d => {
    const sel = $('.d-load', d.root); fillTrackSelect(sel, 'Load track…'); if (d.track) sel.value = d.track.id;
  }));

  // ---- recording
  let rec = null, chunks = [], recStart = 0;
  $('#recBtn').onclick = () => {
    if (rec) { rec.stop(); return; }
    AC.resume();
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
    rec = new MediaRecorder(recDest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 256000 } : {});
    chunks = []; recStart = Date.now();
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType }); rec = null;
      $('#recBtn').classList.remove('on'); $('#recBtn').textContent = '● REC SET';
      $('#recInfo').innerHTML = `Set recorded (${fmtTime((Date.now() - recStart) / 1000)}).
        <button class="btn xs" data-f="mp3">⤓ MP3</button> <button class="btn xs" data-f="wav">⤓ WAV</button> <button class="btn xs" data-f="deliver">➜ Deliver</button>`;
      $$('#recInfo [data-f]').forEach(b => b.onclick = async () => {
        if (b.dataset.f === 'deliver') { showView('deliver'); window.Deliver?.fromBlob(blob, 'DJ set.webm', 'DJ set'); return; }
        toast('Converting…');
        const fd = new FormData(); fd.append('file', blob, 'set.webm'); fd.append('fmt', b.dataset.f);
        const r = await fetch('/api/convert', { method: 'POST', body: fd });
        if (!r.ok) return toast('Conversion failed');
        downloadBlob(await r.blob(), `Stem Studio set ${new Date().toISOString().slice(0, 16).replace(':', '')}.${b.dataset.f}`);
      });
    };
    rec.start(1000);
    $('#recBtn').classList.add('on'); $('#recBtn').textContent = '■ STOP';
  };
  setInterval(() => { if (rec) $('#recInfo').textContent = `Recording ${fmtTime((Date.now() - recStart) / 1000)}`; }, 500);

  // ---- keyboard
  document.addEventListener('keydown', ev => {
    if (!$('#view-dj').classList.contains('active') || ev.target.matches('input[type=number],input:not([type]),select,textarea')) return;
    const k = ev.key;
    if (ev.code === 'Space') { ev.preventDefault(); decks[0].toggle(); }
    else if (k === 'Enter') { ev.preventDefault(); decks[1].toggle(); }
    else if ('1234'.includes(k) && k.length === 1) decks[0].hotCue(+k - 1, ev.shiftKey);
    else if ('7890'.includes(k) && k.length === 1) decks[1].hotCue('7890'.indexOf(k), ev.shiftKey);
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      ev.preventDefault(); mixing = null;
      const x = $('#xfader'); x.value = Math.max(0, Math.min(1, +x.value + (k === 'ArrowLeft' ? -0.05 : 0.05))); setX(+x.value);
    }
  });

  (function frame() {
    if (mixing) {
      const k = Math.min(1, (AC.currentTime - mixing.t0) / mixing.secs);
      const v = mixing.startX + (mixing.endX - mixing.startX) * (0.5 - 0.5 * Math.cos(Math.PI * k));
      $('#xfader').value = v; setX(v);
      if (k >= 1) mixing = null;
    }
    if ($('#view-dj').classList.contains('active')) decks.forEach(d => d.draw());
    else decks.forEach(d => d.checkCuePads(d.pos()));
    requestAnimationFrame(frame);
  })();
  updateKeyMatch();

  return {
    load: (i, id) => decks[i].load(id),
    deck: i => decks[i],
    xfader01: v => { mixing = null; $('#xfader').value = v; setX(v); },
    mixTo, isMixing: () => !!mixing, master: () => master(), decks: () => decks,
    browse: d => { browseIdx += d; showBrowse(); },
    loadBrowsed: i => { const t = browseList()[((browseIdx % browseList().length) + browseList().length) % browseList().length]; if (t) decks[i].load(t.id); },
    nextBeatTime: div => master()?.nextBeat(div) ?? null,
    masterBpm: () => master()?.effBpm || null,
    state: () => decks.map(d => ({ deck: d.name, track: d.track?.title || null, bpm: d.track ? +d.effBpm.toFixed(1) : null, playing: d.playing })),
  };
})();
