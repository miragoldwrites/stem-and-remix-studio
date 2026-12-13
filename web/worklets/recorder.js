// Captures raw audio sample-accurately and posts it to the main thread while recording.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.port.onmessage = e => { this.on = e.data === 'start' ? true : e.data === 'stop' ? false : this.on; if (e.data === 'stop') this.port.postMessage({ done: true }); };
  }
  process(inputs) {
    const inp = inputs[0];
    if (this.on && inp && inp.length) {
      const l = inp[0].slice(), r = (inp[1] || inp[0]).slice();
      this.port.postMessage({ l, r, t: currentTime });
    }
    return true;
  }
}
registerProcessor('stem-recorder', Recorder);
