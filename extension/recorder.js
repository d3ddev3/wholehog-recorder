// Films the game's canvas with the graphics card's encoder and hands the finished packets to store.html,
// which runs in its own process and keeps only the last minutes in memory. Nothing here talks to a network.
(() => {
  if (window !== top) return;
  const STORE = chrome.runtime.getURL('store.html');
  const AFTER_MARK = 3000; // ms that still belong to the clip after F8

  let settings = null, port = null;
  let canvas = null, soundTrack = null, run = null, tabTrack = null;
  let noCopy = false, measuring = false, paused = false, saving = 0, gameFps = 0, flashed = '', flashing = 0;

  // ---------- on-screen sign ----------
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    /* The game's buttons start 22 px below the top edge. Sign and message share one line of 18 px above them. */
    #bar{position:fixed;left:4px;top:2px;right:4px;display:flex;align-items:flex-start;gap:4px}
    #sign,#note{font:600 11px/16px system-ui,sans-serif;color:#fff;background:#000a;border-radius:4px;padding:1px 7px} #sign{flex:none}
    #sign::before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#e33;margin-right:5px}
    #sign.off::before{background:#999} [hidden]{display:none} iframe{display:none}
  </style><div id="bar"><div id="sign" hidden></div><div id="note" hidden></div></div>`;
  const sign = root.getElementById('sign'), note = root.getElementById('note');
  let noteTimer = 0;
  function say(text, ms = 4000) {
    note.textContent = text; note.hidden = false;
    clearTimeout(noteTimer); noteTimer = setTimeout(() => { note.hidden = true; }, ms);
  }
  /** Good news. With the tab as the source it would be in the picture, so there only the toolbar button says it. */
  function tell(text) {
    if (!tabTrack) { say(text); return; }
    chrome.runtime.sendMessage({ badge: 'OK' }).catch(() => {});
    setTimeout(show, 3000);
  }
  function flash(text) { flashed = text; show(); clearTimeout(flashing); flashing = setTimeout(() => { flashed = ''; show(); }, 4000); }
  function show() {
    const on = !!run;
    sign.textContent = on ? `REC${settings.mode === 'all' ? ' everything' : ''}, no HUD (Alt+H)${flashed && `, ${flashed}`}` : 'Recording off';
    sign.classList.toggle('off', !on);
    // With the tab as the source the sign would be in the picture, and Chrome shows its own.
    sign.hidden = !!tabTrack || (!on && !paused);
    chrome.runtime.sendMessage({ badge: on ? 'REC' : '' }).catch(() => {});
  }

  // ---------- connection to the store ----------
  function openStore() {
    const frame = document.createElement('iframe');
    frame.src = STORE;
    frame.addEventListener('load', () => {
      const ch = new MessageChannel();
      port = ch.port1;
      port.onmessage = ({ data }) => fromStore(data);
      frame.contentWindow.postMessage('recorder', new URL(STORE).origin, [ch.port2]);
    });
    root.append(frame);
  }
  function fromStore(m) {
    if (m.settings) {
      const before = JSON.stringify(settings);
      settings = m.settings;
      if (before !== JSON.stringify(settings)) { stop(); tick(); }
    }
    if (m.saved) {
      saving = 0;
      tell(`Saved: ${Math.round(m.saved.seconds)} seconds, ${Math.round(m.saved.bytes / 1e6)} MB${m.saved.removed ? `. ${m.saved.removed} old clips deleted` : ''}`);
    }
    if (m.kept) flash(`${m.kept} saved`);
    if (m.failed) { saving = 0; say(m.failed, 9000); }
  }

  // ---------- recording ----------
  const H264 = ['avc1.64002a', 'avc1.640033', 'avc1.640034', 'avc1.4d0033'];
  // Some drivers offer H.264 only up to Full HD. For larger windows the card's HEVC or AV1 encoder comes next, then the processor.
  const CARD = [...H264, 'hvc1.1.6.L153.B0', 'hvc1.1.6.L156.B0', 'av01.0.12M.08', 'av01.0.13M.08'];
  async function pickVideo(width, height, fps, cardOnly) {
    const bitrate = Math.round(Math.min(24e6, Math.max(6e6, width * height * fps * 0.13)));
    const ways = [];
    for (const codec of CARD) for (const latencyMode of ['realtime', 'quality']) ways.push([codec, 'prefer-hardware', latencyMode]);
    if (!cardOnly) for (const codec of [...H264, 'vp09.00.51.08']) ways.push([codec, 'no-preference', 'realtime']);
    for (const [codec, hardwareAcceleration, latencyMode] of ways) {
      const c = { codec, width, height, bitrate, framerate: fps, latencyMode, hardwareAcceleration };
      if (codec.startsWith('avc1')) c.avc = { format: 'avc' };
      if (codec.startsWith('hvc1')) c.hevc = { format: 'hevc' };
      if ((await VideoEncoder.isConfigSupported(c).catch(() => ({}))).supported) return c;
    }
    return null;
  }
  async function pickAudio(sampleRate, numberOfChannels) {
    for (const codec of ['mp4a.40.2', 'opus']) {
      const c = { codec, sampleRate, numberOfChannels, bitrate: 160000 };
      if ((await AudioEncoder.isConfigSupported(c).catch(() => ({}))).supported) return c;
    }
    return null;
  }

  // Picture and sound come with clocks of their own. Both are moved onto performance.now().
  function clock() {
    let offset = Infinity, last = -1;
    return (ts) => {
      offset = Math.min(offset, performance.now() * 1000 - ts);
      const t = Math.max(last + 1, Math.round(ts + offset));
      last = t;
      return t;
    };
  }
  const describe = (d) => d && (ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
  function post(kind, id, chunk, meta) {
    if (run?.test) return;
    const data = new ArrayBuffer(chunk.byteLength);
    chunk.copyTo(data);
    const c = meta?.decoderConfig;
    const config = c && { ...c, description: describe(c.description) };
    port.postMessage({ kind, id, data, key: chunk.type === 'key', at: chunk.timestamp, duration: chunk.duration || 0, config }, [data]);
  }

  // Ways to get the picture out of the game, best quality first. Which one is cheap depends on the computer, so
  // Shift+F9 measures them. "copy" draws the game into a second canvas without transparency: the browser can keep
  // such frames on the graphics card, while the game's own canvas has an alpha channel and is read back by the processor.
  const WAYS = [
    // Full size at 30 stands before 1920 at 60: the videos are cut upright and run at 30.
    { way: 'copy', max: 0, fps: 60 }, { way: 'copy', max: 0, fps: 30 }, { way: 'copy', max: 1920, fps: 60 }, { way: 'direct', max: 1920, fps: 60 },
    { way: 'direct', max: 0, fps: 30 },    { way: 'copy', max: 1920, fps: 30 }, { way: 'direct', max: 1920, fps: 30 }, { way: 'copy', max: 1280, fps: 30 },
  ];
  const even = (n) => Math.round(n) - (Math.round(n) % 2);
  function fit(w, h, max) { const k = max && w > max ? max / w : 1; return [even(w * k), even(h * k)]; }

  function open(me) {
    const { way, max, fps } = me.how;
    if (tabTrack) return tabTrack.clone();
    if (way === 'direct') return canvas.captureStream(fps).getVideoTracks()[0];
    const c = document.createElement('canvas'), g = c.getContext('2d', { alpha: false }), game = canvas;
    let from = '';
    const size = () => { const now = `${game.width}x${game.height}`; if (now !== from) { from = now; [c.width, c.height] = fit(game.width, game.height, max); } };
    size();
    const track = c.captureStream(0).getVideoTracks()[0];
    let due = 0;
    const draw = (now) => {
      if (!me.live) return;
      requestAnimationFrame(draw);
      if (now < due - 2) return;
      due = Math.max(due + 1000 / fps, now);
      size();
      g.drawImage(game, 0, 0, c.width, c.height);
      track.requestFrame();
    };
    // From a timer, so that this comes after the game's own turn in each frame. Before it the canvas would be empty.
    setTimeout(() => requestAnimationFrame(draw), 0);
    return track;
  }
  function start(test) {
    const me = run = { id: crypto.randomUUID(), live: true, frames: 0, dropped: 0, stops: [], how: test || { way: noCopy ? 'direct' : settings.way, max: settings.max, fps: settings.fps }, test: !!test };
    const track = open(me);
    me.stops.push(() => track.stop());
    if (!test) port.postMessage({ kind: 'begin', id: me.id, source: tabTrack ? 'tab' : 'canvas' });
    film(me, track).catch((e) => fail(me, e));
    hear(me);
    show();
  }
  function hear(me) {
    if (soundTrack && settings.sound) listen(me, soundTrack.clone()).catch((e) => console.warn('Whole Hog Recorder: sound', e));
  }
  function stop() {
    if (!run) return;
    if (!run.test) port.postMessage({ kind: 'end' });
    run.live = false;
    for (const f of run.stops) try { f(); } catch { /* already closed */ }
    run = null;
    show();
  }
  function fail(me, e) {
    console.error('Whole Hog Recorder', e);
    me.error = e;
    if (run !== me || me.test) return;
    stop();
    paused = true; show();
    say(`The recording stopped (${e.message}). Shift+F8 starts it again.`, 15000);
  }

  async function film(me, track) {
    const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 3 }).readable.getReader();
    me.stops.push(() => reader.cancel());
    const time = clock();
    let encoder = null, size = '', lastKey = -Infinity, lastSent = -Infinity;
    const { fps, max } = me.how, gap = 1e6 / fps;
    let scaler = null;
    me.stops.push(() => encoder?.state !== 'closed' && encoder?.close());
    while (me.live) {
      const { value: frame, done } = await reader.read();
      if (done) return;
      if (!me.live) { frame.close(); return; }
      try {
        const now = `${frame.displayWidth}x${frame.displayHeight}`;
        if (size && size !== now) { queueMicrotask(() => { if (run === me) { stop(); tick(); } }); return; }
        if (!encoder) {
          size = now;
          let [w, h] = fit(frame.displayWidth, frame.displayHeight, max);
          let config = await pickVideo(w, h, fps, true);
          if (!config && !me.test) { [w, h] = fit(frame.displayWidth, frame.displayHeight, 1920); config = await pickVideo(w, h, fps, true); }
          if (!config) config = await pickVideo(w, h, fps, false);
          if (config && (config.width < even(frame.displayWidth))) { scaler = new OffscreenCanvas(w, h); scaler.g = scaler.getContext('2d', { alpha: false }); }
          if (!me.live) return;
          if (!config) throw new Error('no video encoder for this picture size');
          encoder = new VideoEncoder({ output: (c, m) => me.live && post('video', me.id, c, m), error: (e) => fail(me, e) });
          encoder.configure(config);
          me.card = config.hardwareAcceleration === 'prefer-hardware'; me.codec = config.codec; me.format = frame.format;
          if (!me.test) port.postMessage({ kind: 'info', id: me.id, info: { size: `${config.width}x${config.height}`, way: tabTrack ? 'tab' : me.how.way, fps, codec: config.codec, card: config.hardwareAcceleration === 'prefer-hardware', mbit: config.bitrate / 1e6 } });
          if (!me.card && !me.test) say('The graphics card cannot record here, so the processor does it. That can slow the game down. Shift+F9 finds the fastest way.', 12000);
        }
        const at = time(frame.timestamp);
        if (at - lastSent < gap * 0.7) continue;            // faster than wanted
        if (encoder.encodeQueueSize > 4) { me.dropped++; continue; } // the game goes first
        const keyFrame = me.wantKey || at - lastKey >= 2e6; // so the first picture after a standstill is one too
        if (keyFrame) { lastKey = at; me.wantKey = false; }
        if (!me.seen && at >= (me.nextLook || 0)) look(me, frame, at);
        if (scaler) scaler.g.drawImage(frame, 0, 0, scaler.width, scaler.height);
        const stamped = new VideoFrame(scaler || frame, { timestamp: at });
        encoder.encode(stamped, { keyFrame });
        stamped.close();
        lastSent = at; me.frames++;
      } finally { frame.close(); }
    }
  }

  // Looks at one tiny copy every 3 seconds until there is a picture. After 30 black seconds the player hears about it.
  function look(me, frame, at) {
    me.nextLook = at + 3e6; me.firstLook ??= at;
    const c = new OffscreenCanvas(16, 9), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(frame, 0, 0, 16, 9);
    const d = g.getImageData(0, 0, 16, 9).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 24) { me.seen = true; return; }
    if (!me.test && !tabTrack && me.how.way === 'copy' && at - me.firstLook > 8e6) { // the copy may be empty where the direct way is not
      me.seen = true; noCopy = true;
      queueMicrotask(() => { if (run === me) { stop(); tick(); } });
      return;
    }
    if (at - me.firstLook > 30e6) { me.seen = true; say('The recorded picture is black. Try F9, or Shift+F9 to test the other ways.', 15000); }
  }

  async function listen(me, track) {
    me.stops.push(() => track.stop());
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    me.stops.push(() => reader.cancel());
    const time = clock();
    let encoder = null, shape = '', next = 0;
    me.stops.push(() => encoder?.state !== 'closed' && encoder?.close());
    while (me.live) {
      const { value: data, done } = await reader.read();
      if (done) return;
      try {
        if (!me.live) return;
        const now = `${data.sampleRate}/${data.numberOfChannels}`;
        const at = time(data.timestamp);
        // The encoder counts samples by itself, so after a hole it has to begin again.
        if (encoder && (now !== shape || Math.abs(at - next) > 80000)) {
          const old = encoder; encoder = null;
          await old.flush().catch(() => {});
          if (old.state !== 'closed') old.close();
        }
        if (!encoder) {
          const config = await pickAudio(data.sampleRate, data.numberOfChannels);
          if (!config || !me.live) return;
          encoder = new AudioEncoder({ output: (c, m) => me.live && post('audio', me.id, c, m), error: (e) => console.warn('Whole Hog Recorder: sound', e) });
          encoder.configure(config);
          shape = now; next = at;
        }
        const planes = new Float32Array(data.numberOfFrames * data.numberOfChannels);
        for (let ch = 0; ch < data.numberOfChannels; ch++) {
          data.copyTo(planes.subarray(ch * data.numberOfFrames, (ch + 1) * data.numberOfFrames), { planeIndex: ch, format: 'f32-planar' });
        }
        const stamped = new AudioData({ format: 'f32-planar', sampleRate: data.sampleRate, numberOfChannels: data.numberOfChannels, numberOfFrames: data.numberOfFrames, timestamp: next, data: planes });
        encoder.encode(stamped);
        stamped.close();
        next += Math.round((data.numberOfFrames / data.sampleRate) * 1e6);
      } finally { data.close(); }
    }
  }

  // ---------- moments ----------
  // Things that happen all the time are kept only once in a while, in seconds.
  const PAUSE = { kill: 0, revive: 0, capture: 0, defuse: 0, assist: 20, heal: 45, build: 45, deliver: 120, death: 30, respawn: 180, shooting: 120 };
  const KIND = { headshot: 'kill', down: 'death', revived: 'revive' }; // the others are their own kind
  const last = {};
  watchMoments((seen, lasted = 0) => {
    const what = KIND[seen] || seen, now = performance.now();
    if (!(what in PAUSE) || !run || run.test || !settings || settings.mode === 'f8' || !settings[`m_${what}`]) return;
    if (now - (last[what] ?? -Infinity) < PAUSE[what] * 1000) return;
    last[what] = now;
    port.postMessage({ kind: 'moment', what: seen, at: now * 1000, lasted, stats: { recorded: run.frames, dropped: run.dropped, gameFps } });
    if (settings.mode === 'moments') flash(`${seen}, saving by itself`);
  });
  // For saving the whole play: menus and the black screen after a death are left out.
  setInterval(() => {
    if (!run || run.test || settings?.mode !== 'all') return;
    port.postMessage({ kind: 'now', at: performance.now() * 1000, playing: isPlaying(), stats: { recorded: run.frames, dropped: run.dropped, gameFps } });
  }, 1000);

  // ---------- begin and end by itself ----------
  function tick() {
    if (measuring) return;
    if (!canvas?.isConnected) canvas = [...document.querySelectorAll('#app canvas')].find((c) => c.width > 300) || null;
    const want = port && settings && settings.auto && !paused && !document.hidden && (canvas || tabTrack);
    if (want && !run) start();
    if (!want && run) stop();
  }
  document.addEventListener('visibilitychange', tick);
  document.addEventListener('whole-hog-sound', (e) => {
    const track = e.target.srcObject?.getAudioTracks()[0];
    if (!track) return;
    const first = !soundTrack;
    soundTrack = track;
    if (!run) return;
    if (first) hear(run); else { stop(); tick(); } // a new sound source needs a new part
  });

  // ---------- find the cheapest way ----------
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let turns = 0; // frames of the page, so of the game
  requestAnimationFrame(function turn() { turns++; requestAnimationFrame(turn); });
  async function speed(ms) { const n = turns, t = performance.now(); await wait(ms); return Math.round(((turns - n) * 1000) / (performance.now() - t)); }
  async function measure() {
    if (measuring || !canvas || !settings || document.hidden) return;
    if (tabTrack) dropTab();
    measuring = true; stop();
    const rows = [];
    let done = '';
    try {
      say('Measuring, about one minute. Please stand still in the game and press nothing.', 60000);
      await wait(2000);
      const before = await speed(4000);
      for (const how of WAYS) {
        start(how);
        const me = run;
        await wait(1500);
        const sent = me.frames, game = await speed(3500), got = Math.round((me.frames - sent) / 3.5);
        const row = { ...how, game, got, card: !!me.card, codec: me.codec || '', format: me.format || '', black: !me.seen, error: me.error?.message || '' };
        stop(); rows.push(row);
        if (document.hidden) throw new Error('the game was not in front');
        await wait(700);
      }
      const after = await speed(4000), free = Math.max(before, after);
      const good = rows.filter((r) => !r.black && !r.error && r.got >= Math.min(r.fps, r.game) * 0.75);
      if (!good.length) throw new Error('no way gives a picture');
      // The first one, so the best looking, that costs less than a tenth. Otherwise the cheapest.
      const best = good.find((r) => r.game >= free * 0.9) || good.reduce((a, b) => (b.game > a.game ? b : a));
      port.postMessage({ kind: 'measured', result: { free, rows, canvas: `${canvas.width}x${canvas.height}`, best: WAYS.findIndex((w) => w.way === best.way && w.max === best.max && w.fps === best.fps) }, how: { way: best.way, max: best.max, fps: best.fps } });
      const text = `Done. ${free} fps without recording, ${best.game} with it. The best way is now set.`;
      done = text;
    } catch (e) { done = `Measuring stopped: ${e.message}`; }
    stop(); measuring = false; tick();
    if (done) setTimeout(() => say(done, 12000), 1000);
  }

  // ---------- keys ----------
  function mark() {
    if (!run) { say(paused ? 'Recording is off. Shift+F8 turns it on.' : 'Nothing is being recorded yet.'); return; }
    port.postMessage({ kind: 'mark', id: run.id, at: performance.now() * 1000 });
    tell('Got it, saving in a moment');
    clearTimeout(saving);
    saving = setTimeout(() => {
      port.postMessage({ kind: 'save', stats: { recorded: run?.frames || 0, dropped: run?.dropped || 0, gameFps } });
      if (run) run.wantKey = true;
    }, AFTER_MARK);
  }
  function pause() {
    paused = !paused;
    tick(); show();
    say(paused ? 'Recording off' : 'Recording on');
  }
  function useTab(track) {
    tabTrack = track;
    track.onended = () => { if (tabTrack === track) { tabTrack = null; stop(); tick(); } };
    note.hidden = true;
    stop(); tick();
  }
  /** Back to the picture without HUD. True if there was one to drop. */
  function dropTab() {
    if (!tabTrack) return false;
    const old = tabTrack; tabTrack = null; old.stop();
    stop(); tick(); show();
    say('The HUD is out of the picture again');
    return true;
  }
  // Alt+H, handled in background.js. Without the permission it ends in F9's way, where Chrome asks.
  chrome.runtime.onMessage.addListener(async (m) => {
    if (m.hud === undefined || measuring || dropTab()) return;
    if (!m.hud) { say('Alt+H is not unlocked yet: click the extension\'s icon, then "Unlock Alt+H".', 8000); return; }
    const width = Math.round(innerWidth * devicePixelRatio), height = Math.round(innerHeight * devicePixelRatio);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
        chromeMediaSource: 'tab', chromeMediaSourceId: m.hud, maxWidth: width, maxHeight: height, minWidth: width, minHeight: height, maxFrameRate: settings?.fps || 60 } } });
      useTab(stream.getVideoTracks()[0]);
    } catch (e) { say(`That did not work: ${e.message}`, 8000); }
  });
  async function withHud() {
    if (dropTab()) return;
    const mine = crypto.randomUUID();
    try {
      navigator.mediaDevices.setCaptureHandleConfig({ handle: mine, permittedOrigins: [location.origin] });
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: settings?.fps || 60, width: { ideal: Math.round(innerWidth * devicePixelRatio) }, height: { ideal: Math.round(innerHeight * devicePixelRatio) } }, audio: false,
        preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
      });
      const track = stream.getVideoTracks()[0];
      if (track.getCaptureHandle?.()?.handle !== mine) { // another tab or window was picked
        track.stop();
        say('That was not the tab with the game. Nothing of it was recorded.', 8000);
        return;
      }
      useTab(track);
    } catch (e) {
      say(e.name === 'NotAllowedError' ? 'Without permission the picture stays without the HUD.' : `That did not work: ${e.message}`, 8000);
    }
  }
  addEventListener('keydown', (e) => {
    if ((e.code !== 'F8' && e.code !== 'F9') || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat || !port) return;
    if (!chrome.runtime?.id) { say('The extension was updated. Please reload the game.', 10000); return; }
    if (measuring) return;
    if (e.code === 'F9' && e.shiftKey) measure();
    else if (e.code === 'F9') withHud();
    else if (e.shiftKey) pause();
    else mark();
  }, true);

  // How smoothly the game itself runs, written into each clip's details.
  let count = 0, since = performance.now();
  requestAnimationFrame(function beat(now) {
    count++;
    if (now - since >= 5000) { gameFps = Math.round((count * 1000) / (now - since)); count = 0; since = now; }
    requestAnimationFrame(beat);
  });

  document.documentElement.append(host);
  openStore();
  setInterval(tick, 1000);
})();
