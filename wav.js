// WAV encoding and peak normalization. Plain script so it loads in the
// offscreen page and in Node for testing.

(function (root) {
  function measurePeak(chunks) {
    let p = 0;
    for (const ch of chunks) {
      for (const d of ch) {
        for (let i = 0; i < d.length; i++) {
          const a = d[i] < 0 ? -d[i] : d[i];
          if (a > p) p = a;
        }
      }
    }
    return p;
  }

  function writeStr(view, off, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  }

  function wavHeader(frames, sampleRate, bitDepth, numCh) {
    const bps = bitDepth / 8;
    const blockAlign = numCh * bps;
    const dataSize = frames * blockAlign;
    if (dataSize + 36 > 0xffffffff) throw new Error('Recording is too long for a single WAV file (4 GB limit).');
    const h = new DataView(new ArrayBuffer(44));
    writeStr(h, 0, 'RIFF');
    h.setUint32(4, 36 + dataSize, true);
    writeStr(h, 8, 'WAVE');
    writeStr(h, 12, 'fmt ');
    h.setUint32(16, 16, true);
    h.setUint16(20, 1, true); // PCM
    h.setUint16(22, numCh, true);
    h.setUint32(24, sampleRate, true);
    h.setUint32(28, sampleRate * blockAlign, true);
    h.setUint16(32, blockAlign, true);
    h.setUint16(34, bitDepth, true);
    writeStr(h, 36, 'data');
    h.setUint32(40, dataSize, true);
    return new Uint8Array(h.buffer);
  }

  // chunks: array of [Float32Array left, Float32Array right]
  // Returns { parts: Uint8Array[] (header first), clipped: number of clamped samples }.
  // Parts are kept small so a long take never needs one huge contiguous buffer.
  function encodeWav(chunks, sampleRate, bitDepth, scale) {
    if (bitDepth !== 16 && bitDepth !== 24) throw new Error('bitDepth must be 16 or 24');
    let frames = 0;
    for (const ch of chunks) frames += ch[0].length;

    const parts = [wavHeader(frames, sampleRate, bitDepth, 2)];
    const bps = bitDepth / 8;
    const CHUNKS_PER_PART = 64;
    let clipped = 0;

    for (let start = 0; start < chunks.length; start += CHUNKS_PER_PART) {
      const group = chunks.slice(start, start + CHUNKS_PER_PART);
      let gFrames = 0;
      for (const ch of group) gFrames += ch[0].length;
      const out = new Uint8Array(gFrames * 2 * bps);
      let o = 0;

      for (const [L, R] of group) {
        const n = L.length;
        for (let i = 0; i < n; i++) {
          for (let c = 0; c < 2; c++) {
            let s = (c === 0 ? L[i] : R[i]) * scale;
            if (bitDepth === 24) {
              if (s > 1) { s = 1; clipped++; } else if (s < -1) { s = -1; clipped++; }
              const x = Math.round(s * 8388607);
              out[o] = x & 255;
              out[o + 1] = (x >> 8) & 255;
              out[o + 2] = (x >> 16) & 255;
              o += 3;
            } else {
              // 16-bit with TPDF dither
              let x = Math.round(s * 32767 + (Math.random() - Math.random()));
              if (x > 32767) { x = 32767; clipped++; } else if (x < -32768) { x = -32768; clipped++; }
              out[o] = x & 255;
              out[o + 1] = (x >> 8) & 255;
              o += 2;
            }
          }
        }
      }
      parts.push(out);
    }
    return { parts, clipped, frames };
  }

  root.TarWav = { measurePeak, encodeWav };
})(typeof globalThis !== 'undefined' ? globalThis : this);
