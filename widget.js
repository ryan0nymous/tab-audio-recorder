// Floating widget, injected into the page when the toolbar icon is clicked.
// Clicking the icon again shows or hides it.

(() => {
  // A widget from before the extension was reloaded is dead (its messages go
  // nowhere), so remove it and build a fresh one instead of toggling it.
  if (window.__tarWidget) {
    let alive = false;
    try { alive = window.__tarWidget.alive(); } catch (e) {}
    if (alive) {
      window.__tarWidget.toggle();
      return;
    }
    delete window.__tarWidget;
  }
  document.querySelectorAll('[data-tar-widget]').forEach((el) => el.remove());

  const DEFAULTS = { gainDb: 0, normalize: true, targetDb: -3, format: 'wav24', pos: null, minimized: false };
  let settings = { ...DEFAULTS };
  let phase = 'idle';
  let hasLast = false;
  let lastMeterAt = 0;
  let elapsed = 0;

  // Meter display state, per channel, in dB.
  const meter = {
    latest: [-Infinity, -Infinity],
    disp: [-Infinity, -Infinity],
    hold: [-Infinity, -Infinity],
    holdAt: [0, 0],
    maxPk: -Infinity,
  };

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, "Segoe UI", sans-serif; }
    .w { width: 292px; background: #17181b; color: #e8e8ea; border: 1px solid #34363c; border-radius: 10px;
         box-shadow: 0 8px 28px rgba(0,0,0,.45); font-size: 12px; overflow: hidden; user-select: none; outline: none; }
    .hdr { display: flex; align-items: center; gap: 6px; padding: 7px 8px 7px 10px; background: #202227;
           cursor: grab; border-bottom: 1px solid #2c2e33; }
    .hdr:active { cursor: grabbing; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #555; flex: none; }
    .dot.armed { background: #e0a400; }
    .dot.recording { background: #ff3b3b; animation: blink 1s steps(2) infinite; }
    .dot.saving { background: #4c8fd6; }
    @keyframes blink { 50% { opacity: .25; } }
    .title { font-weight: 600; letter-spacing: .2px; }
    .sp { flex: 1; }
    .ico { background: none; border: 0; color: #aaa; font-size: 15px; line-height: 1; width: 22px; height: 22px;
           border-radius: 5px; cursor: pointer; padding: 0; }
    .ico:hover { background: #33363c; color: #fff; }
    .body { padding: 9px 10px 10px; display: flex; flex-direction: column; gap: 8px; }
    .w.min .body { display: none; }
    .statusrow { display: flex; align-items: baseline; justify-content: space-between; }
    .phase { font-weight: 700; letter-spacing: 1px; font-size: 11px; color: #9a9ca3; }
    .phase.armed { color: #e0a400; } .phase.recording { color: #ff4d4d; } .phase.saving { color: #6aa7e8; }
    .time { font-variant-numeric: tabular-nums; font-size: 17px; font-weight: 600; color: #f2f2f2; }
    .src { color: #8b8d94; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: -4px; }
    .meter { display: flex; flex-direction: column; gap: 3px; }
    .row { display: flex; align-items: center; gap: 5px; }
    .row .lab { width: 9px; color: #8b8d94; font-size: 10px; }
    .bar { position: relative; flex: 1; height: 10px; border-radius: 2px; overflow: hidden;
           background: linear-gradient(90deg, #1f9d55 0%, #1f9d55 70%, #c9c227 82%, #e0a400 88%, #ff3b3b 96%, #ff3b3b 100%); }
    .mask { position: absolute; top: 0; bottom: 0; right: 0; left: 0; background: #2a2c31; }
    .zone { position: absolute; top: 0; bottom: 0; border-left: 1px solid rgba(255,255,255,.55);
            border-right: 1px solid rgba(255,255,255,.55); background: rgba(255,255,255,.07); pointer-events: none; }
    .hold { position: absolute; top: 0; bottom: 0; width: 2px; background: #fff; display: none; }
    .scale { position: relative; height: 11px; margin-left: 14px; color: #74767d; font-size: 9px; }
    .scale span { position: absolute; transform: translateX(-50%); }
    .readout { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #a8aab0; }
    .pk { font-variant-numeric: tabular-nums; cursor: pointer; }
    .pk:hover { text-decoration: underline; }
    .pk b { color: #f2f2f2; }
    .flag { font-weight: 700; font-size: 10px; padding: 1px 5px; border-radius: 3px; visibility: hidden; }
    .flag.over { visibility: visible; background: #6b4d00; color: #ffd36b; }
    .flag.clip { visibility: visible; background: #8a1414; color: #fff; }
    .ctl { display: flex; align-items: center; gap: 6px; }
    .ctl label { color: #a8aab0; }
    .ctl .grow { flex: 1; }
    input[type=range] { flex: 1; accent-color: #e0a400; height: 16px; margin: 0; }
    .gv { width: 52px; text-align: right; font-variant-numeric: tabular-nums; }
    select { background: #24262b; color: #e8e8ea; border: 1px solid #3a3d44; border-radius: 5px; padding: 2px 4px; font-size: 11px; }
    input[type=checkbox] { accent-color: #e0a400; margin: 0 4px 0 0; vertical-align: -2px; }
    .small { background: #2a2c31; color: #ddd; border: 1px solid #3a3d44; border-radius: 5px; padding: 3px 8px;
             font-size: 11px; cursor: pointer; }
    .small:hover:not(:disabled) { background: #34373d; }
    .btns { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; margin-top: 2px; }
    .big { border: 0; border-radius: 7px; padding: 9px 4px; font-size: 12px; font-weight: 700; cursor: pointer;
           letter-spacing: .4px; color: #fff; }
    .big:disabled { opacity: .35; cursor: default; }
    .arm { background: #8a6400; } .arm.on { background: #4a4c52; }
    .rec { background: #b81f1f; } .rec:hover:not(:disabled) { background: #d22a2a; }
    .stop { background: #3a3d44; } .stop:hover:not(:disabled) { background: #4a4e56; }
    .note { min-height: 15px; font-size: 11px; color: #a8aab0; line-height: 1.35; }
    .note.ok { color: #6fd18f; } .note.warn { color: #ffcc55; } .note.error { color: #ff7a7a; }
    .resave { width: 100%; }
    .hint { color: #6c6e75; font-size: 10px; text-align: center; }
  `;

  const HTML = `
    <div class="w" tabindex="-1">
      <div class="hdr">
        <span class="dot"></span><span class="title">Tab Recorder</span><span class="sp"></span>
        <button class="ico" data-a="min" title="Minimize">&#8211;</button>
        <button class="ico" data-a="close" title="Hide (recording keeps going, click the toolbar icon to bring it back)">&#215;</button>
      </div>
      <div class="body">
        <div class="statusrow"><span class="phase">IDLE</span><span class="time">00:00.0</span></div>
        <div class="src">Source: this tab (press ARM)</div>
        <div class="meter">
          <div class="row"><span class="lab">L</span><div class="bar"><div class="mask"></div><div class="zone"></div><div class="hold"></div></div></div>
          <div class="row"><span class="lab">R</span><div class="bar"><div class="mask"></div><div class="zone"></div><div class="hold"></div></div></div>
          <div class="scale"></div>
          <div class="readout">
            <span class="pk" title="Loudest peak at the current gain. Click to reset.">Peak <b>-inf</b> dBFS</span>
            <span class="flag"></span>
          </div>
        </div>
        <div class="ctl">
          <label>Gain</label>
          <input type="range" class="gain" min="-24" max="36" step="0.5" value="0" title="Double-click to reset to 0 dB" />
          <span class="gv">+0.0 dB</span>
          <button class="small" data-a="auto" title="Set gain so the loudest peak heard since ARM sits at -4.5 dBFS">Auto</button>
        </div>
        <div class="ctl">
          <label><input type="checkbox" class="norm" />Normalize peak to</label>
          <select class="target">
            <option value="-6">-6</option><option value="-4.5">-4.5</option>
            <option value="-3">-3</option><option value="-1">-1</option>
          </select>
          <span>dBFS</span>
        </div>
        <div class="ctl">
          <label>Format</label>
          <select class="fmt grow">
            <option value="wav24">WAV 24-bit</option>
            <option value="wav16">WAV 16-bit (dithered)</option>
            <option value="mp3-320">MP3 320 kbps</option>
            <option value="mp3-192">MP3 192 kbps</option>
          </select>
        </div>
        <div class="btns">
          <button class="big arm" data-a="arm">ARM</button>
          <button class="big rec" data-a="start">1 &#9679; REC</button>
          <button class="big stop" data-a="stop">2 &#9632; STOP</button>
        </div>
        <div class="note"></div>
        <button class="small resave" data-a="resave" hidden>Save last take again</button>
        <div class="hint">Alt+Shift+1 start &#183; Alt+Shift+2 stop &#183; keys 1 / 2 when this panel has focus</div>
      </div>
    </div>`;

  // ---------- build ----------

  const host = document.createElement('div');
  host.setAttribute('data-tar-widget', '');
  host.style.cssText = 'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${CSS}</style>${HTML}`;
  document.documentElement.appendChild(host);

  const $ = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const el = {
    w: $('.w'), hdr: $('.hdr'), dot: $('.dot'), phase: $('.phase'), time: $('.time'), src: $('.src'),
    bars: $$('.bar'), pk: $('.pk'), flag: $('.flag'), gain: $('.gain'), gv: $('.gv'),
    norm: $('.norm'), target: $('.target'), fmt: $('.fmt'), note: $('.note'), resave: $('.resave'),
    arm: $('[data-a=arm]'), rec: $('[data-a=start]'), stop: $('[data-a=stop]'), scale: $('.scale'),
  };
  const masks = el.bars.map((b) => b.querySelector('.mask'));
  const holds = el.bars.map((b) => b.querySelector('.hold'));

  // IEC 60268-18 style scale: more room near the top, where -6 to -3 lives.
  function iec(db) {
    if (!(db > -70)) return 0;
    if (db < -60) return (db + 70) * 0.25;
    if (db < -50) return (db + 60) * 0.5 + 2.5;
    if (db < -40) return (db + 50) * 0.75 + 7.5;
    if (db < -30) return (db + 40) * 1.5 + 15;
    if (db < -20) return (db + 30) * 2 + 30;
    if (db < 0) return (db + 20) * 2.5 + 50;
    return 100;
  }

  el.scale.innerHTML = [-60, -40, -30, -20, -12, -6, -3, 0]
    .map((d) => `<span style="left:${iec(d)}%">${d}</span>`)
    .join('');

  function placeZone() {
    const hi = settings.normalize ? settings.targetDb : -3;
    const lo = Math.min(-6, hi - 1.5);
    for (const b of el.bars) {
      const z = b.querySelector('.zone');
      z.style.left = iec(lo) + '%';
      z.style.width = iec(hi) - iec(lo) + '%';
    }
  }

  // ---------- messaging ----------

  async function bg(cmd, extra = {}) {
    try {
      const res = await chrome.runtime.sendMessage({ target: 'bg', cmd, ...extra });
      if (res && res.state) applyState(res.state);
      if (res && !res.ok) showNote(res.error, 'error');
      return res;
    } catch (e) {
      showNote('Lost contact with the extension. Reload this page and click the icon again.', 'error');
      return null;
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.to !== 'tar-widget') return;
    if (msg.type === 'status') applyState(msg.state);
    else if (msg.type === 'note') showNote(msg.text, msg.level);
    else if (msg.type === 'meter') onMeter(msg);
    else if (msg.type === 'source' && phase !== 'idle') {
      el.src.textContent = 'Source: ' + msg.title;
      el.src.title = msg.title;
    }
  });

  function applyState(s) {
    phase = s.phase;
    hasLast = s.hasLast;
    // While idle the engine has not read the saved settings yet, so only take
    // its gain once it is armed (Auto changes it there).
    if (s.phase !== 'idle' && typeof s.gainDb === 'number' && s.gainDb !== settings.gainDb) {
      settings.gainDb = s.gainDb;
      saveSettings();
    }
    if (s.phase === 'idle') {
      el.src.textContent = 'Source: this tab (press ARM)';
    } else if (s.sourceTitle) {
      el.src.textContent = 'Source: ' + s.sourceTitle;
      el.src.title = s.sourceTitle;
    }
    if (s.phase === 'recording' && elapsed === 0) el.time.textContent = fmtTime(0);
    render();
  }

  function onMeter(m) {
    lastMeterAt = performance.now();
    meter.latest = m.peakDb.slice();
    const pk = Math.max(m.peakDb[0], m.peakDb[1]);
    if (pk > meter.maxPk) meter.maxPk = pk;
    if (m.phase === 'recording') {
      elapsed = m.elapsed;
      el.time.textContent = fmtTime(elapsed);
    }
  }

  // ---------- rendering ----------

  function fmtTime(s) {
    const m = Math.floor(s / 60);
    const sec = s - m * 60;
    const h = Math.floor(m / 60);
    const mm = String(m % 60).padStart(2, '0');
    const ss = sec.toFixed(1).padStart(4, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function fmtDb(d) {
    return d === -Infinity || !(d > -200) ? '-inf' : (d > 0 ? '+' : '') + d.toFixed(1);
  }

  function render() {
    el.dot.className = 'dot ' + phase;
    el.phase.className = 'phase ' + phase;
    el.phase.textContent = { idle: 'IDLE', armed: 'ARMED', recording: 'RECORDING', saving: 'SAVING' }[phase] || phase;
    if (phase !== 'recording' && phase !== 'saving') elapsed = 0;

    el.arm.textContent = phase === 'idle' ? 'ARM' : 'DISARM';
    el.arm.classList.toggle('on', phase !== 'idle');
    el.arm.disabled = phase === 'recording' || phase === 'saving';
    el.rec.disabled = phase === 'recording' || phase === 'saving';
    el.stop.disabled = phase !== 'recording';
    el.resave.hidden = !hasLast || phase === 'recording' || phase === 'saving';

    el.gain.value = settings.gainDb;
    el.gv.textContent = (settings.gainDb > 0 ? '+' : '') + settings.gainDb.toFixed(1) + ' dB';
    el.norm.checked = settings.normalize;
    el.target.value = String(settings.targetDb);
    el.target.disabled = !settings.normalize;
    el.fmt.value = settings.format;
    el.w.classList.toggle('min', settings.minimized);
    placeZone();
  }

  let lastFrame = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (now - lastMeterAt > 300) meter.latest = [-Infinity, -Infinity];

    for (let c = 0; c < 2; c++) {
      const t = meter.latest[c];
      // fast attack, 24 dB/s fall
      meter.disp[c] = t >= meter.disp[c] ? t : Math.max(t, meter.disp[c] - 24 * dt);
      if (t >= meter.hold[c]) {
        meter.hold[c] = t;
        meter.holdAt[c] = now;
      } else if (now - meter.holdAt[c] > 1500) {
        meter.hold[c] = Math.max(t, meter.hold[c] - 30 * dt);
      }
      masks[c].style.left = iec(meter.disp[c]) + '%';
      const hp = iec(meter.hold[c]);
      holds[c].style.display = hp > 0.5 ? 'block' : 'none';
      holds[c].style.left = `calc(${hp}% - 1px)`;
    }

    el.pk.innerHTML = `Peak <b>${fmtDb(meter.maxPk)}</b> dBFS`;
    if (meter.maxPk >= 0) {
      if (settings.normalize) {
        el.flag.className = 'flag over';
        el.flag.textContent = 'OVER 0 (fixed on save)';
      } else {
        el.flag.className = 'flag clip';
        el.flag.textContent = 'CLIP';
      }
    } else {
      el.flag.className = 'flag';
    }
    requestAnimationFrame(frame);
  }

  let noteTimer = null;
  function showNote(text, level = 'info') {
    el.note.textContent = text || '';
    el.note.className = 'note ' + (level || 'info');
    clearTimeout(noteTimer);
    if (level === 'info' || level === 'ok') noteTimer = setTimeout(() => (el.note.textContent = ''), 12000);
  }

  // ---------- settings ----------

  function saveSettings() {
    chrome.storage.local.set(settings).catch(() => {});
  }

  function pushOptions() {
    saveSettings();
    render();
    bg('setOptions', {
      options: { gainDb: settings.gainDb, normalize: settings.normalize, targetDb: settings.targetDb, format: settings.format },
    });
  }

  function resetPeakHold() {
    meter.maxPk = -Infinity;
    meter.hold = [-Infinity, -Infinity];
    bg('resetPeak');
  }

  // ---------- actions ----------

  async function act(a) {
    switch (a) {
      case 'arm':
        if (phase === 'idle') {
          showNote('Arming this tab.');
          resetPeakHold();
          const r = await bg('arm');
          if (r && r.ok) showNote('Armed. Play your audio, watch the meter, then press 1 REC.');
        } else {
          await bg('disarm');
          showNote('');
        }
        break;
      case 'start': {
        const r = await bg('start');
        if (r && r.ok) {
          elapsed = 0;
          showNote('');
        }
        break;
      }
      case 'stop':
        await bg('stop');
        break;
      case 'auto': {
        const r = await bg('autoLevel');
        if (r && r.ok) {
          settings.gainDb = r.gainDb;
          saveSettings();
          resetPeakHold();
          render();
          showNote(`Gain set to ${fmtDb(r.gainDb)} dB.`, 'ok');
        }
        break;
      }
      case 'resave':
        await bg('resave');
        break;
      case 'min':
        settings.minimized = !settings.minimized;
        saveSettings();
        render();
        break;
      case 'close':
        host.style.display = 'none';
        break;
    }
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (b && !b.disabled) act(b.dataset.a);
  });

  el.pk.addEventListener('click', resetPeakHold);

  el.gain.addEventListener('input', () => {
    settings.gainDb = parseFloat(el.gain.value);
    meter.maxPk = -Infinity;
    pushOptions();
  });
  el.gain.addEventListener('dblclick', () => {
    settings.gainDb = 0;
    meter.maxPk = -Infinity;
    pushOptions();
  });
  el.norm.addEventListener('change', () => {
    settings.normalize = el.norm.checked;
    pushOptions();
  });
  el.target.addEventListener('change', () => {
    settings.targetDb = parseFloat(el.target.value);
    pushOptions();
  });
  el.fmt.addEventListener('change', () => {
    settings.format = el.fmt.value;
    pushOptions();
  });

  // Keys 1 and 2 work while the panel has focus. They are stopped here so the
  // page (YouTube uses number keys to seek) does not also react.
  el.w.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === '1') { e.preventDefault(); e.stopPropagation(); if (!el.rec.disabled) act('start'); }
    else if (e.key === '2') { e.preventDefault(); e.stopPropagation(); if (!el.stop.disabled) act('stop'); }
  });
  el.w.addEventListener('pointerdown', () => el.w.focus({ preventScroll: true }));

  // ---------- dragging ----------

  let drag = null;
  el.hdr.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = host.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    el.hdr.setPointerCapture(e.pointerId);
  });
  el.hdr.addEventListener('pointermove', (e) => {
    if (!drag) return;
    placeAt(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  el.hdr.addEventListener('pointerup', () => {
    if (!drag) return;
    drag = null;
    const r = host.getBoundingClientRect();
    settings.pos = { x: r.left, y: r.top };
    saveSettings();
  });

  function placeAt(x, y) {
    const r = host.getBoundingClientRect();
    x = Math.max(0, Math.min(window.innerWidth - r.width, x));
    y = Math.max(0, Math.min(window.innerHeight - 30, y));
    host.style.left = x + 'px';
    host.style.top = y + 'px';
    host.style.right = 'auto';
  }

  window.addEventListener('resize', () => {
    if (settings.pos) placeAt(settings.pos.x, settings.pos.y);
  });

  // ---------- public toggle ----------

  window.__tarWidget = {
    alive() {
      try { return !!chrome.runtime.id; } catch (e) { return false; }
    },
    toggle() {
      host.style.display = host.style.display === 'none' ? '' : 'none';
      if (host.style.display !== 'none') bg('hello');
    },
  };

  // ---------- start up ----------

  chrome.storage.local.get(DEFAULTS).then((s) => {
    settings = { ...DEFAULTS, ...s };
    if (settings.pos) placeAt(settings.pos.x, settings.pos.y);
    render();
    bg('hello');
  });
  render();
  requestAnimationFrame(frame);
})();
