# Tab Audio Recorder

A Chrome extension (Manifest V3) that records a tab's audio from the digital source (no loopback
cable, no microphone), with a floating level meter, gain, auto-level and peak normalization. It
saves WAV (24-bit or 16-bit) or MP3 through the normal Save As dialog.

<img src="screenshots/widget.png" width="320" alt="The recorder widget while recording">

## Install (one time)

1. Download this repo: click **Code → Download ZIP** above, then unzip it somewhere permanent
   (or `git clone https://github.com/ryan0nymous/tab-audio-recorder.git`).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder (the one that contains `manifest.json`).
5. Click the puzzle-piece icon in the toolbar and pin **Tab Audio Recorder**
   so the red dot icon stays visible.

## Recording

1. Go to the tab with the audio and click the red dot icon. The widget appears
   on top of the page. Drag it by its title bar. Click the icon again to hide
   or show it.
2. Press **ARM**. Chrome starts capturing that tab and you still hear it
   normally. The meter is live from this point.
3. Play the loudest part and watch the meter. Press **Auto** if you want the
   gain set for you (it puts the loudest peak heard since ARM at -4.5 dBFS).
4. Press **1 REC** to start and **2 STOP** to stop.
5. The Save As dialog opens. Name the file and pick the folder.

If you cancel the dialog by accident, press **Save last take again**. The take
stays in memory until you start the next recording.

After a take, the widget stays armed, so you can press REC again right away.
Press **DISARM** to release the tab.

### Shortcuts

- `Alt+Shift+1` starts recording (it arms the current tab first if needed).
- `Alt+Shift+2` stops and saves.
- Keys `1` and `2` also work while the widget has focus (click on it first).

To change the shortcuts, go to `chrome://extensions/shortcuts`.

## Levels

- **Normalize peak to** (on by default, -3 dBFS): when you stop, the whole take
  is scaled so its loudest sample lands exactly on the target. Choose -6, -4.5,
  -3 or -1. The take is recorded internally in 32-bit float, so nothing clips
  while recording even if the meter goes over 0. That's why the flag says
  "OVER 0 (fixed on save)" in amber instead of CLIP.
- **Gain** (-24 to +36 dB) changes the level going to the recorder and the
  meter. It doesn't change what you hear. With Normalize on, the gain mostly
  affects how the meter reads. With Normalize off, the file is written at the
  gain you set and anything over 0 dBFS is clipped (the red CLIP flag warns you,
  and the note after saving says how many samples clipped).
- Click the **Peak** readout to reset it. Double-click the gain slider to reset
  it to 0 dB.
- The bracket on the meter marks the -6 to target window.

## Format

Everything is recorded at 48 kHz stereo.

- **WAV 24-bit** (default).
- **WAV 16-bit** with TPDF dither, if a program needs 16-bit.
- **MP3 320 kbps** or **MP3 192 kbps** (constant bitrate, encoded with LAME).
  When Normalize is on, MP3s are aimed 0.5 dB under the target, because MP3
  decoding usually pushes the peaks up by about that much. A take normalized
  to -3 decodes at about -3.1 dBFS.

The format can be changed at any time before you press STOP.

Files are named after the source, which is the captured tab's title at the
moment you press STOP (the same text as the widget's Source line). YouTube's
"(3) " notification count and " - YouTube" are dropped, so
`(3) Artist - Song Name - YouTube` saves as `Artist - Song Name.mp3`. If
autoplay moves to another video while the tab is armed, the Source line and the
name follow it. You can still change the name in the Save As dialog, and if a
file with that name already exists in the folder, Windows asks before
replacing it.

## Limits

- Only tab audio is recorded, not the microphone or other apps.
- Chrome's own pages (`chrome://...`, the Web Store, the new tab page) can't be
  captured. Clicking the icon on one shows **n/a** on the icon, and hovering
  the icon shows the reason. The n/a goes away when that tab opens a normal page.
- No server or other program needs to be running. Chrome loads the extension
  from this folder, so leave the folder where it is.
- A take is held in memory until it's saved, roughly 23 MB a minute. A one-hour
  take needs about 1.4 GB of free memory. WAV files max out at about 4 hours
  at 24-bit/48 kHz.
- MP3 encoding takes a while on long takes, roughly 6 seconds per minute of
  audio (a one-hour take takes about 6 to 7 minutes). The widget shows SAVING
  and the meter pauses until the Save As dialog opens. WAV saves almost at once.
- Reloading the page removes the widget but not the recording. Click the icon
  again to bring the widget back. Closing the captured tab stops the recording
  and opens the save dialog.
- If ARM says Chrome won't allow capture, click the extension icon on that tab
  once and press ARM again. Chrome only allows tab capture after you've clicked
  the extension on that tab.

## Files

- `manifest.json`: extension settings and shortcuts
- `background.js`: toolbar icon, shortcuts, tab capture permission, Save As
- `offscreen.js`, `offscreen.html`: the capture engine (stream, gain, recording, normalizing)
- `recorder-worklet.js`: audio thread that collects samples and measures levels
- `wav.js`: WAV encoder and peak measurement
- `mp3.js`: MP3 export using `lib/lame.min.js` (lamejs 1.2.1, see below)
- `widget.js`: the floating panel

## Credits and licence

- MP3 encoding uses **[LAME](https://lame.sourceforge.io/)** through [lamejs](https://github.com/zhuker/lamejs) 1.2.1
  (`lib/lame.min.js`), licensed under the **GNU LGPL**. Its licence is in
  [`lib/LAME-LICENSE.txt`](lib/LAME-LICENSE.txt).
- Everything else: © RJ (ryan0nymous). All rights reserved. The code is shared here to read and
  install for personal use; no licence to redistribute it is granted.
