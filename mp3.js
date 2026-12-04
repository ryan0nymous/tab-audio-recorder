// MP3 encoding with lamejs (lib/lame.min.js, LGPL). Plain script so it loads
// in the offscreen page and in Node for testing.

(function (root) {
  // chunks: array of [Float32Array left, Float32Array right]
  // Returns { parts: Int8Array[], clipped, frames }.
  function encodeMp3(chunks, sampleRate, kbps, scale) {
    const lame = root.lamejs;
    if (!lame || !lame.Mp3Encoder) throw new Error('MP3 encoder library did not load.');
    const enc = new lame.Mp3Encoder(2, sampleRate, kbps);
    const parts = [];
    let clipped = 0;
    let frames = 0;
    let L16 = new Int16Array(0);
    let R16 = new Int16Array(0);

    const toInt16 = (src, dst) => {
      for (let i = 0; i < src.length; i++) {
        // TPDF dither, then clamp
        let x = Math.round(src[i] * scale * 32767 + (Math.random() - Math.random()));
        if (x > 32767) { x = 32767; clipped++; } else if (x < -32768) { x = -32768; clipped++; }
        dst[i] = x;
      }
    };

    for (const [L, R] of chunks) {
      const n = L.length;
      if (L16.length !== n) {
        L16 = new Int16Array(n);
        R16 = new Int16Array(n);
      }
      toInt16(L, L16);
      toInt16(R, R16);
      const out = enc.encodeBuffer(L16, R16);
      if (out.length) parts.push(out);
      frames += n;
    }
    const tail = enc.flush();
    if (tail.length) parts.push(tail);
    return { parts, clipped, frames };
  }

  root.TarMp3 = { encodeMp3 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
