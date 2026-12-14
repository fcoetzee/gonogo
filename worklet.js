// Microphone analysis on the audio thread.
// Per 128-sample block: context time of the block, peak power above the hit-band cutoff (default 2.5 kHz)
// (two cascaded high-pass biquads, so cue tones under 1 kHz barely register),
// and mean broadband power. Posted to the main thread in batches.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.setCutoff(2500);
    this.st = [{ x1: 0, x2: 0, y1: 0, y2: 0 }, { x1: 0, x2: 0, y1: 0, y2: 0 }];
    this.buf = [];
    this.port.onmessage = e => { if (e.data && e.data.f0) this.setCutoff(e.data.f0); };
  }
  // High-pass cutoff in Hz (the hit band starts here). Set from the app's Hit band setting.
  setCutoff(f0) {
    const Q = Math.SQRT1_2;
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), al = Math.sin(w) / (2 * Q), a0 = 1 + al;
    this.b = [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0];
    this.a = [-2 * c / a0, (1 - al) / a0];
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      let hp = 0, full = 0;
      const b = this.b, a = this.a;
      for (let i = 0; i < ch.length; i++) {
        let x = ch[i];
        full += x * x;
        for (const s of this.st) {
          const y = b[0] * x + b[1] * s.x1 + b[2] * s.x2 - a[0] * s.y1 - a[1] * s.y2;
          s.x2 = s.x1; s.x1 = x; s.y2 = s.y1; s.y1 = y; x = y;
        }
        const p = x * x;
        if (p > hp) hp = p;
      }
      this.buf.push(currentFrame / sampleRate, hp, full / ch.length);
      if (this.buf.length >= 3 * 8) { this.port.postMessage(this.buf); this.buf = []; }
    }
    return true;
  }
}
registerProcessor('mic-processor', MicProcessor);
