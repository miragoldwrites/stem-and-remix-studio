// Shared effects: voice FX for samples, deck FX units, reverb impulses, worklet loading.
const FX = (() => {
  const impulses = new WeakMap();
  function impulse(ctx, seconds = 2.4, decay = 2.8) {
    let byLen = impulses.get(ctx);
    if (!byLen) { byLen = {}; impulses.set(ctx, byLen); }
    const k = seconds + ':' + decay;
    if (byLen[k]) return byLen[k];
    const len = Math.floor(ctx.sampleRate * seconds), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return (byLen[k] = buf);
  }

  function driveCurve(amount) {
    const n = 2048, c = new Float32Array(n), k = amount * 60;
    for (let i = 0; i < n; i++) { const x = i / n * 2 - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
    return c;
  }
  function crushCurve(bits) {
    const n = 4096, c = new Float32Array(n), steps = Math.pow(2, bits);
    for (let i = 0; i < n; i++) { const x = i / n * 2 - 1; c[i] = Math.round(x * steps) / steps; }
    return c;
  }

  const reversed = new WeakMap();
  function reverseBuffer(ctx, buf) {
    if (reversed.has(buf)) return reversed.get(buf);
    const out = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const s = buf.getChannelData(c), d = out.getChannelData(c);
      for (let i = 0, n = s.length; i < n; i++) d[i] = s[n - 1 - i];
    }
    reversed.set(buf, out);
    return out;
  }

  // Voice/sample effects. fx = {radio, robot, echo, reverb} (0..1 amounts). Returns {input, output}.
  function voiceChain(ctx, fx = {}, bpm = 120) {
    const input = ctx.createGain(), output = ctx.createGain();
    let node = input;
    if (fx.radio > 0) {
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 350 + 400 * fx.radio;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200 - 1600 * fx.radio;
      const sh = ctx.createWaveShaper(); sh.curve = driveCurve(0.2 + fx.radio * 0.6);
      const g = ctx.createGain(); g.gain.value = 0.7;
      node.connect(hp); hp.connect(lp); lp.connect(sh); sh.connect(g); node = g;
    }
    if (fx.robot > 0) {
      const ring = ctx.createGain(); ring.gain.value = 0;
      const osc = ctx.createOscillator(); osc.frequency.value = 40 + 60 * fx.robot; osc.connect(ring.gain); osc.start();
      const mix = ctx.createGain(), dry = ctx.createGain(); dry.gain.value = 1 - fx.robot * 0.85;
      node.connect(ring); node.connect(dry); ring.connect(mix); dry.connect(mix); node = mix;
    }
    node.connect(output);
    if (fx.echo > 0) {
      const d = ctx.createDelay(4); d.delayTime.value = (60 / bpm) * 0.75;
      const fb = ctx.createGain(); fb.gain.value = 0.25 + 0.4 * fx.echo;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 300;
      const wet = ctx.createGain(); wet.gain.value = 0.35 + 0.4 * fx.echo;
      node.connect(d); d.connect(hp); hp.connect(fb); fb.connect(d); hp.connect(wet); wet.connect(output);
    }
    if (fx.reverb > 0) {
      const cv = ctx.createConvolver(); cv.buffer = impulse(ctx, 1.2 + 2 * fx.reverb);
      const wet = ctx.createGain(); wet.gain.value = 0.25 + 0.5 * fx.reverb;
      node.connect(cv); cv.connect(wet); wet.connect(output);
    }
    return { input, output };
  }

  // Deck effect units. kind 'send' = added on top of dry; 'insert' = replaces dry by `wet` amount.
  const DECK_FX = {
    echo: { label: 'Echo', kind: 'send' },
    reverb: { label: 'Reverb', kind: 'send' },
    flanger: { label: 'Flanger', kind: 'send' },
    phaser: { label: 'Phaser', kind: 'insert' },
    crush: { label: 'Bitcrush', kind: 'insert' },
    gate: { label: 'Trans Gate', kind: 'insert' },
  };
  function deckFx(ctx, type) {
    const input = ctx.createGain(), output = ctx.createGain();
    const unit = { input, output, kind: DECK_FX[type].kind, set() {} , stop() {} };
    if (type === 'echo') {
      const d = ctx.createDelay(4), fb = ctx.createGain(), hp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 250; fb.gain.value = 0.5;
      input.connect(d); d.connect(hp); hp.connect(fb); fb.connect(d); hp.connect(output);
      unit.set = (beat, beats) => d.delayTime.setTargetAtTime(Math.min(3.9, beat * beats), ctx.currentTime, 0.02);
    } else if (type === 'reverb') {
      const cv = ctx.createConvolver(); cv.buffer = impulse(ctx, 3, 2.2); input.connect(cv); cv.connect(output);
    } else if (type === 'flanger') {
      const d = ctx.createDelay(0.05), fb = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();
      d.delayTime.value = 0.004; depth.gain.value = 0.003; fb.gain.value = 0.6;
      lfo.connect(depth); depth.connect(d.delayTime); lfo.start();
      input.connect(d); d.connect(fb); fb.connect(d); d.connect(output);
      unit.set = (beat, beats) => { lfo.frequency.value = 1 / (beat * beats * 4); };
      unit.stop = () => lfo.stop();
    } else if (type === 'phaser') {
      let n = input; const lfo = ctx.createOscillator(), depth = ctx.createGain(); depth.gain.value = 900; lfo.start();
      for (let i = 0; i < 6; i++) {
        const ap = ctx.createBiquadFilter(); ap.type = 'allpass'; ap.frequency.value = 1100; ap.Q.value = 0.7;
        lfo.connect(depth); depth.connect(ap.frequency); n.connect(ap); n = ap;
      }
      const mix = ctx.createGain(); input.connect(mix); n.connect(mix); mix.gain.value = 0.6; mix.connect(output);
      unit.set = (beat, beats) => { lfo.frequency.value = 1 / (beat * beats * 4); };
      unit.stop = () => lfo.stop();
    } else if (type === 'crush') {
      const sh = ctx.createWaveShaper(); sh.curve = crushCurve(4); input.connect(sh); sh.connect(output);
      unit.set = (beat, beats) => { sh.curve = crushCurve(Math.max(2, Math.min(8, Math.round(2 + beats * 1.5)))); };
    } else if (type === 'gate') {
      const g = ctx.createGain(); g.gain.value = 0; const lfo = ctx.createOscillator(); lfo.type = 'square';
      const off = ctx.createConstantSource(); off.offset.value = 0.5; off.start();
      const amt = ctx.createGain(); amt.gain.value = 0.5; lfo.connect(amt); amt.connect(g.gain); off.connect(g.gain); lfo.start();
      input.connect(g); g.connect(output);
      unit.set = (beat, beats) => { lfo.frequency.value = 1 / (beat * beats); };
      unit.stop = () => { lfo.stop(); off.stop(); };
    }
    return unit;
  }

  let workletsReady = null;
  function loadWorklets() {
    if (!workletsReady) {
      workletsReady = Promise.all([
        AC.audioWorklet.addModule('worklets/pitch.js'),
        AC.audioWorklet.addModule('worklets/recorder.js'),
      ]).catch(e => { console.warn('Worklets unavailable', e); workletsReady = null; throw e; });
    }
    return workletsReady;
  }

  return { impulse, voiceChain, deckFx, DECK_FX, reverseBuffer, loadWorklets };
})();
