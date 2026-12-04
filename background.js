// Service worker: injects the widget, gets the tab-capture stream id, relays
// messages between the widget (content script) and the offscreen capture engine,
// and runs the Save As download.

const OFFSCREEN_URL = 'offscreen.html';
const DEFAULTS = { gainDb: 0, normalize: true, targetDb: -3, format: 'wav24' };

const widgetTabs = new Set();
const ourDownloads = new Map(); // download id -> filename
const namesByUrl = new Map(); // take blob url -> filename, so "Save again" reuses it
let creatingOffscreen = null;
let captureTabId = null;

async function getCaptureTabId() {
  if (captureTabId == null) {
    captureTabId = (await chrome.storage.session.get({ captureTabId: null })).captureTabId;
  }
  return captureTabId;
}

// Turn a tab title into a file name: drop YouTube's "(3) " notification
// count and " - YouTube" suffix, and characters Windows won't allow.
function titleToFilename(title) {
  return (title || '')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s+-\s+YouTube$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/^[.\s]+|[.\s]+$/g, '');
}

// ---------- offscreen document ----------

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA', 'BLOBS'],
        justification: 'Capture tab audio and encode it to a WAV file.',
      })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

async function toOffscreen(cmd, extra = {}) {
  await ensureOffscreen();
  for (let i = 0; i < 20; i++) {
    try {
      // target and cmd go last so a forwarded widget message (which carries
      // target: 'bg') can't overwrite the address.
      const res = await chrome.runtime.sendMessage({ ...extra, target: 'offscreen', cmd });
      if (res) {
        if (!res.ok) throw new Error(res.error || 'Recorder error');
        return res;
      }
    } catch (e) {
      if (!/Receiving end does not exist|message port closed/i.test(e.message)) throw e;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The recorder engine did not respond.');
}

// ---------- relaying to widgets ----------

function relay(payload) {
  for (const tabId of widgetTabs) {
    chrome.tabs.sendMessage(tabId, { to: 'tar-widget', ...payload }).catch(() => widgetTabs.delete(tabId));
  }
  if (payload.type === 'status') updateBadge(payload.state.phase);
}

function note(text, level = 'info') {
  relay({ type: 'note', text, level });
}

function updateBadge(phase) {
  if (phase === 'recording') {
    chrome.action.setBadgeText({ text: 'REC' });
    chrome.action.setBadgeBackgroundColor({ color: '#d62828' });
  } else if (phase === 'armed') {
    chrome.action.setBadgeText({ text: 'ARM' });
    chrome.action.setBadgeBackgroundColor({ color: '#c98a00' });
  } else if (phase === 'saving') {
    chrome.action.setBadgeText({ text: 'SAVE' });
    chrome.action.setBadgeBackgroundColor({ color: '#3a6ea5' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// ---------- arming ----------

async function getOptions() {
  return chrome.storage.local.get(DEFAULTS);
}

async function arm(tabId) {
  const st = (await toOffscreen('getState')).state;
  if (st.phase === 'recording' || st.phase === 'saving') {
    throw new Error('Stop the current recording first.');
  }
  if (st.phase !== 'idle') await toOffscreen('disarm');

  const tab = await chrome.tabs.get(tabId);
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (e) {
    throw new Error(
      'Chrome would not allow capture of this tab. Click the extension icon on this tab, then press ARM again. ' +
        '(Chrome pages like chrome:// and the Web Store cannot be captured.)'
    );
  }
  captureTabId = tabId;
  await chrome.storage.session.set({ captureTabId: tabId });
  return toOffscreen('arm', { streamId, title: tab.title || '', options: await getOptions() });
}

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'bg') return;
  handle(msg, sender).then(
    (res) => sendResponse({ ok: true, ...(res || {}) }),
    (err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) })
  );
  return true;
});

async function handle(msg, sender) {
  const fromTab = sender.tab && sender.tab.id;
  if (fromTab != null && msg.cmd !== 'bye') widgetTabs.add(fromTab);

  switch (msg.cmd) {
    // from the widget
    case 'hello':
      return toOffscreen('getState');
    case 'bye':
      widgetTabs.delete(fromTab);
      return {};
    case 'arm':
      return arm(fromTab);
    case 'start': {
      const st = (await toOffscreen('getState')).state;
      if (st.phase === 'idle') await arm(fromTab);
      return toOffscreen('start');
    }
    case 'disarm':
    case 'stop':
    case 'setOptions':
    case 'autoLevel':
    case 'resetPeak':
    case 'resave': {
      const { target, cmd, ...rest } = msg;
      return toOffscreen(cmd, rest);
    }

    // from the offscreen engine
    case 'relay':
      relay(msg.payload);
      return {};
    case 'download':
      startDownload(msg.url, msg.ext, msg.title);
      return {};
    case 'forget':
      namesByUrl.delete(msg.url);
      return {};
  }
  throw new Error('Unknown command: ' + msg.cmd);
}

// ---------- saving ----------

async function startDownload(url, ext, armedTitle) {
  let filename = namesByUrl.get(url);
  if (!filename) {
    // Prefer the tab's title right now, since it may have changed since ARM.
    let title = armedTitle;
    try {
      const id = await getCaptureTabId();
      if (id != null) title = (await chrome.tabs.get(id)).title || title;
    } catch (e) {
      // tab is gone, keep the title from when it was armed
    }
    filename = (titleToFilename(title) || 'tab-audio') + '.' + ext;
    namesByUrl.set(url, filename);
  }
  try {
    const id = await chrome.downloads.download({ url, filename, saveAs: true, conflictAction: 'uniquify' });
    ourDownloads.set(id, filename);
    note('Choose where to save the file.');
  } catch (e) {
    note('Save was canceled or failed. Press "Save last take again" to retry.', 'warn');
  }
}

chrome.downloads.onChanged.addListener((d) => {
  if (!ourDownloads.has(d.id)) return;
  if (d.filename && d.filename.current) ourDownloads.set(d.id, d.filename.current);
  if (d.state && d.state.current === 'complete') {
    const name = ourDownloads.get(d.id).split(/[\\/]/).pop();
    ourDownloads.delete(d.id);
    note('Saved: ' + name, 'ok');
  } else if ((d.state && d.state.current === 'interrupted') || (d.error && d.error.current)) {
    ourDownloads.delete(d.id);
    note('Save was canceled. Press "Save last take again" to retry.', 'warn');
  }
});

// ---------- toolbar icon and shortcuts ----------

const ICON_TITLE = 'Tab Audio Recorder';

// Clear a tab's "n/a" badge so it shows the normal REC/ARM badge again.
function clearTabBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: null }).catch(() => {});
  chrome.action.setTitle({ tabId, title: ICON_TITLE }).catch(() => {});
}

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['widget.js'] });
    widgetTabs.add(tab.id);
    clearTabBadge(tab.id);
  } catch (e) {
    console.warn('Widget injection failed on', tab.url, e);
    chrome.action.setBadgeText({ tabId: tab.id, text: 'n/a' });
    chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#555' });
    chrome.action.setTitle({
      tabId: tab.id,
      title: 'Tab Audio Recorder cannot open on this page: ' + (e && e.message ? e.message : e),
    });
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  try {
    const st = (await toOffscreen('getState')).state;
    if (command === 'start-recording') {
      if (st.phase === 'recording' || st.phase === 'saving') return;
      if (st.phase === 'idle') {
        const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        await arm(t.id);
      }
      await toOffscreen('start');
    } else if (command === 'stop-recording') {
      if (st.phase === 'recording') await toOffscreen('stop');
    }
  } catch (e) {
    note(e.message, 'error');
  }
});

chrome.tabs.onRemoved.addListener((tabId) => widgetTabs.delete(tabId));
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  // A page load wipes the injected widget, and any "n/a" from the last page.
  if (info.status === 'loading') {
    widgetTabs.delete(tabId);
    clearTabBadge(tabId);
  }
  // Keep the widget's Source line in step with the captured tab's title.
  if (info.title && tabId === (await getCaptureTabId())) {
    relay({ type: 'source', title: info.title });
    const engine = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (engine.length) toOffscreen('setSourceTitle', { title: info.title }).catch(() => {});
  }
});
