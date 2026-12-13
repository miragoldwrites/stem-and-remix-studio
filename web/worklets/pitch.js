// Granular pitch shifter: shifts pitch by `ratio` without changing speed. Used for DJ keylock and key shift.
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }]; }
  constructor() {
    super();
    this.N = 16384; this.W = 2048;
    this.buf = [new Float32Array(this.N), new Float32Array(this.N)];
    this.w = 0; this.p = 0;
  }
  read(b, pos) {
    const N = this.N; pos = ((pos % N) + N) % N;
    const i = Math.floor(pos), f = pos - i;
    return b[i] * (1 - f) + b[(i + 1) % N] * f;
  }
  process(inputs, outputs, params) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const ratio = params.ratio[0], n = inp[0].length, W = this.W, N = this.N;
    const bypass = Math.abs(ratio - 1) < 0.0005;
    for (let c = 0; c < out.length; c++) {
      const src = inp[Math.min(c, inp.length - 1)], b = this.buf[c % 2], o = out[c];
      let w = this.w, p = this.p;
      for (let i = 0; i < n; i++) {
        b[w] = src[i];
        if (bypass) { o[i] = src[i]; }
        else {
          const p2 = (p + 0.5) % 1;
          const d1 = 4 + p * W, d2 = 4 + p2 * W;
          const g1 = Math.sin(Math.PI * p) ** 2, g2 = Math.sin(Math.PI * p2) ** 2;
          o[i] = this.read(b, w - d1) * g1 + this.read(b, w - d2) * g2;
          p += (1 - ratio) / W; p -= Math.floor(p);
        }
        w = (w + 1) % N;
      }
      if (c === out.length - 1) { this.w = w; this.p = p; }
    }
    return true;
  }
}
registerProcessor('pitch-shifter', PitchShifter);
