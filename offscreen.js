// Offscreen capture engine. Holds the tab stream, keeps the tab audible,
// applies gain, records through the worklet, normalizes and encodes the WAV.

const dbToLin = (db) => Math.pow(10, db / 20);
const linToDb = (l) => (l > 0 ? 20 * Math.log10(l) : -Infinity);
const AUTO_LEVEL_TARGET_DB = -4.5; // middle of the -6 to -3 window
const GAIN_MIN = -24;
const GAIN_MAX = 36;

const state = {
  phase: 'idle', // idle | armed | recording | saving
  gainDb: 0,
  normalize: true,
  targetDb: -3,
  format: 'wav24', // wav24 | wav16 | mp3-320 | mp3-192
  sourceTitle: '',
  sampleRate: 48000,
};

let ctx = null;
let stream = null;
let source = null;
let gainNode = null;
let recNode = null;
let sink = null;

let chunks = [];
let framesRecorded = 0;
let prePeakMax = 0; // loudest pre-gain peak since arming or last reset (linear)
let stopResolve = null;
let last = null; // { url, filename }

function send(msg) {
  return chrome.runtime.sendMessage({ target: 'bg', ...msg }).catch(() => {});
}

function publicState() {
  return { ...state, hasLast: !!last };
}

function pushStatus() {
  send({ cmd: 'relay', payload: { type: 'status', state: publicState() } });
}

function applyOptions(o = {}) {
  if (typeof o.gainDb === 'number') {
    state.gainDb = Math.max(GAIN_MIN, Math.min(GAIN_MAX, o.gainDb));
    if (gainNode) gainNode.gain.setTargetAtTime(dbToLin(state.gainDb), ctx.currentTime, 0.02);
  }
  if (typeof o.normalize === 'boolean') state.normalize = o.normalize;
  if (typeof o.targetDb === 'number') state.targetDb = Math.min(-0.1, o.targetDb);
  if (FORMATS.includes(o.format)) state.format = o.format;
}

const FORMATS = ['wav24', 'wav16', 'mp3-320', 'mp3-192'];

function encode(chunks, scale) {
  const f = state.format;
  if (f.startsWith('mp3')) {
    const kbps = f === 'mp3-192' ? 192 : 320;
    // MP3 decoding usually overshoots peaks by about 0.5 dB, so aim that much
    // lower when normalizing and the decoded file lands on the target.
    const mp3Scale = state.normalize ? scale * dbToLin(-0.5) : scale;
    const r = TarMp3.encodeMp3(chunks, state.sampleRate, kbps, mp3Scale);
    return { ...r, ext: 'mp3', type: 'audio/mpeg' };
  }
  const r = TarWav.encodeWav(chunks, state.sampleRate, f === 'wav16' ? 16 : 24, scale);
  return { ...r, ext: 'wav', type: 'audio/wav' };
}

// ---------- capture ----------

async function arm(streamId, title, options) {
  if (state.phase !== 'idle') await disarm();
  applyOptions(options);

  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });

  // Fixed at 48 kHz so every format works (MP3 tops out at 48 kHz).
  ctx = new AudioContext({ latencyHint: 'playback', sampleRate: 48000 });
  await ctx.audioWorklet.addModule('recorder-worklet.js');
  await ctx.resume();
  state.sampleRate = ctx.sampleRate;

  source = ctx.createMediaStreamSource(stream);
  // Capturing a tab mutes it, so send the untouched signal back to the speakers.
  source.connect(ctx.destination);

  gainNode = ctx.createGain();
  gainNode.gain.value = dbToLin(state.gainDb);

  recNode = new AudioWorkletNode(ctx, 'tar-recorder', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });
  recNode.port.onmessage = onWorkletMessage;

  // Keep the worklet in the rendering graph without making any sound.
  sink = ctx.createGain();
  sink.gain.value = 0;

  source.connect(gainNode).connect(recNode).connect(sink).connect(ctx.destination);

  stream.getAudioTracks()[0].addEventListener('ended', onTrackEnded);

  prePeakMax = 0;
  state.sourceTitle = title || '';
  state.phase = 'armed';
  pushStatus();
}

async function disarm() {
  if (state.phase === 'recording') await stop();
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (ctx) await ctx.close().catch(() => {});
  ctx = stream = source = gainNode = recNode = sink = null;
  state.phase = 'idle';
  pushStatus();
}

async function onTrackEnded() {
  // The captured tab was closed or capture was stopped from Chrome's UI.
  if (state.phase === 'recording') await stop();
  await disarm();
  send({ cmd: 'relay', payload: { type: 'note', level: 'warn', text: 'Capture ended (the tab was closed or capture was stopped).' } });
}

function onWorkletMessage(e) {
  const m = e.data;
  if (m.type === 'data') {
    chunks.push(m.ch);
    framesRecorded += m.ch[0].length;
  } else if (m.type === 'meter') {
    const g = dbToLin(state.gainDb);
    const pre = Math.max(m.peak[0], m.peak[1]) / g;
    if (pre > prePeakMax) prePeakMax = pre;
    send({
      cmd: 'relay',
      payload: {
        type: 'meter',
        peakDb: [linToDb(m.peak[0]), linToDb(m.peak[1])],
        rmsDb: [linToDb(m.rms[0]), linToDb(m.rms[1])],
        elapsed: state.phase === 'recording' ? framesRecorded / state.sampleRate : 0,
        phase: state.phase,
      },
    });
  } else if (m.type === 'stopped') {
    if (stopResolve) stopResolve();
    stopResolve = null;
  }
}

// ---------- recording ----------

function start() {
  if (state.phase !== 'armed') throw new Error('Press ARM first.');
  if (last) {
    URL.revokeObjectURL(last.url);
    send({ cmd: 'forget', url: last.url });
    last = null;
  }
  chunks = [];
  framesRecorded = 0;
  recNode.port.postMessage({ cmd: 'rec', on: true });
  state.phase = 'recording';
  pushStatus();
}

async function stop() {
  if (state.phase !== 'recording') return;
  state.phase = 'saving';
  pushStatus();

  await new Promise((resolve) => {
    stopResolve = resolve;
    recNode.port.postMessage({ cmd: 'rec', on: false });
    setTimeout(resolve, 2000); // safety net if the worklet is gone
  });

  try {
    if (!framesRecorded) throw new Error('Nothing was recorded.');
    const peak = TarWav.measurePeak(chunks);
    let scale = 1;
    let summary;
    if (state.normalize && peak > 0) {
      scale = dbToLin(state.targetDb) / peak;
      summary = `Normalized peak ${linToDb(peak).toFixed(1)} to ${state.targetDb} dBFS (${(20 * Math.log10(scale)).toFixed(1)} dB)`;
    } else {
      summary = `Peak ${linToDb(peak).toFixed(1)} dBFS, not normalized`;
    }
    const { parts, clipped, ext, type } = encode(chunks, scale);
    chunks = [];
    const blob = new Blob(parts, { type });
    last = { url: URL.createObjectURL(blob), ext };

    const secs = (framesRecorded / state.sampleRate).toFixed(1);
    let text = `${secs}s recorded. ${summary}.`;
    if (clipped) text += ` Warning: ${clipped} samples clipped. Turn on Normalize or lower the gain.`;
    send({ cmd: 'relay', payload: { type: 'note', level: clipped ? 'warn' : 'info', text } });
    // The service worker names the file after the captured tab's title.
    send({ cmd: 'download', url: last.url, ext, title: state.sourceTitle });
  } catch (e) {
    send({ cmd: 'relay', payload: { type: 'note', level: 'error', text: e.message } });
  } finally {
    chunks = [];
    state.phase = stream && stream.active ? 'armed' : 'idle';
    pushStatus();
  }
}

function autoLevel() {
  if (state.phase === 'idle') throw new Error('Press ARM and play some audio first.');
  if (prePeakMax < 1e-4) throw new Error('No audio heard yet. Play the loudest part, then press Auto.');
  let g = AUTO_LEVEL_TARGET_DB - linToDb(prePeakMax);
  g = Math.round(Math.max(GAIN_MIN, Math.min(GAIN_MAX, g)) * 2) / 2;
  applyOptions({ gainDb: g });
  pushStatus();
  return { gainDb: state.gainDb };
}

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  handle(msg).then(
    (res) => sendResponse({ ok: true, state: publicState(), ...(res || {}) }),
    (err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err), state: publicState() })
  );
  return true;
});

async function handle(msg) {
  switch (msg.cmd) {
    case 'getState':
      return {};
    case 'arm':
      return arm(msg.streamId, msg.title, msg.options);
    case 'disarm':
      return disarm();
    case 'start':
      return start();
    case 'stop':
      return stop();
    case 'setOptions':
      applyOptions(msg.options);
      pushStatus();
      return {};
    case 'autoLevel':
      return autoLevel();
    case 'resetPeak':
      prePeakMax = 0;
      return {};
    case 'resave':
      if (!last) throw new Error('No take to save yet.');
      send({ cmd: 'download', url: last.url, ext: last.ext, title: state.sourceTitle });
      return {};
    case 'setSourceTitle':
      if (msg.title) state.sourceTitle = msg.title;
      return {};
  }
  throw new Error('Unknown command: ' + msg.cmd);
}
