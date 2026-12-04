// AudioWorklet: measures peak/RMS for the meter and, while recording, collects
// stereo float samples in 4096-frame chunks and posts them to the main thread.

class TarRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.chunkFrames = 4096;
    this.newBuf();
    this.pos = 0;
    this.meterEvery = Math.round(sampleRate / 25); // about 25 meter updates a second
    this.meterFrames = 0;
    this.peak = [0, 0];
    this.sumSq = [0, 0];
    this.zero = new Float32Array(128);

    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'rec') {
        if (m.on) {
          this.pos = 0;
          this.newBuf();
          this.recording = true;
        } else {
          this.recording = false;
          this.flush();
          this.port.postMessage({ type: 'stopped' });
        }
      }
    };
  }

  newBuf() {
    this.buf = [new Float32Array(this.chunkFrames), new Float32Array(this.chunkFrames)];
  }

  flush() {
    if (this.pos > 0) {
      const ch = [this.buf[0].slice(0, this.pos), this.buf[1].slice(0, this.pos)];
      this.port.postMessage({ type: 'data', ch }, [ch[0].buffer, ch[1].buffer]);
      this.pos = 0;
      this.newBuf();
    }
  }

  process(inputs) {
    const input = inputs[0] || [];
    const n = input.length ? input[0].length : 128;
    const chans = [input[0] || this.zero, input[1] || input[0] || this.zero];

    for (let c = 0; c < 2; c++) {
      const d = chans[c];
      let p = this.peak[c];
      let s = this.sumSq[c];
      for (let i = 0; i < n; i++) {
        const v = d[i];
        const a = v < 0 ? -v : v;
        if (a > p) p = a;
        s += v * v;
      }
      this.peak[c] = p;
      this.sumSq[c] = s;
    }

    if (this.recording) {
      let off = 0;
      while (off < n) {
        const take = Math.min(n - off, this.chunkFrames - this.pos);
        this.buf[0].set(chans[0].subarray(off, off + take), this.pos);
        this.buf[1].set(chans[1].subarray(off, off + take), this.pos);
        this.pos += take;
        off += take;
        if (this.pos === this.chunkFrames) {
          const ch = this.buf;
          this.port.postMessage({ type: 'data', ch }, [ch[0].buffer, ch[1].buffer]);
          this.newBuf();
          this.pos = 0;
        }
      }
    }

    this.meterFrames += n;
    if (this.meterFrames >= this.meterEvery) {
      const f = this.meterFrames;
      this.port.postMessage({
        type: 'meter',
        peak: [this.peak[0], this.peak[1]],
        rms: [Math.sqrt(this.sumSq[0] / f), Math.sqrt(this.sumSq[1] / f)],
      });
      this.peak = [0, 0];
      this.sumSq = [0, 0];
      this.meterFrames = 0;
    }
    return true;
  }
}

registerProcessor('tar-recorder', TarRecorder);
