// Sits unseen in the game's page, in a process of its own. Keeps the last minutes in memory, writes a clip on request.
import { readSettings, writeSettings, save, tidy } from './shelf.js';

let cached = readSettings();
let port = null, parts = [], marks = [], busy = Promise.resolve();
const length = (p) => (p.video.length ? p.video.at(-1).at - p.video[0].at : 0);

/** Throws away what is older than the wanted length, but keeps enough for the longest clip of moments. A part may only begin with a key frame. */
function forget() {
  let spare = parts.reduce((n, p) => n + length(p), 0) - Math.max(cached.minutes * 60e6, LONGEST + NEAR + 10e6);
  while (spare > 0 && parts.length) {
    const p = parts[0], total = length(p);
    if (parts.length > 1 && total <= spare) { parts.shift(); spare -= total; continue; }
    const limit = p.video[0].at + spare;
    let k = -1;
    for (let i = 1; i < p.video.length && p.video[i].at <= limit; i++) if (p.video[i].key) k = i;
    if (k > 0) {
      p.video.splice(0, k);
      const from = p.video[0].at, a = p.audio.findIndex((x) => x.at >= from);
      p.audio.splice(0, a < 0 ? p.audio.length : a);
    }
    break;
  }
}

async function write(stats) {
  if (pending) marks = [...pending.marks, ...marks]; // they are inside the long clip then
  // A resize or F9 begins a new part. Wanted are the parts with a mark, and the one before if the mark came right after a change.
  const wanted = new Set(), has = (p, m) => p.video.length && m.at >= p.video[0].at && m.at <= p.video.at(-1).at + 1e6;
  for (const m of marks) {
    const i = parts.findLastIndex((p) => has(p, m));
    if (i < 0) continue;
    wanted.add(parts[i]);
    if (i && m.at - parts[i].video[0].at < 12e6) wanted.add(parts[i - 1]);
  }
  // Memory can hold more than the player asked for.
  const since = (parts.at(-1)?.video.at(-1)?.at ?? 0) - cached.minutes * 60e6;
  const trimmed = (p) => { let k = 0; for (let i = 1; i < p.video.length && p.video[i].at <= since; i++) if (p.video[i].key) k = i; return k ? { ...p, video: p.video.slice(k) } : p; };
  const ready = parts.filter((p) => wanted.has(p) && p.video.at(-1).at > since).map(trimmed).filter((p) => length(p) >= 1e6), noted = marks;
  const open = parts.at(-1);
  parts = open ? [{ ...open, video: [], audio: [] }] : [];
  marks = []; pending = null;
  if (!ready.length) throw new Error('nothing was recorded yet');
  let seconds = 0, bytes = 0;
  for (const p of ready) {
    await room(p);
    const clip = await save(p, noted, { source: p.source, ...p.info, ...stats });
    seconds += clip.seconds; bytes += clip.bytes;
  }
  const { removed } = await tidy(cached.limitGb);
  new BroadcastChannel('clips').postMessage('new');
  return { seconds, bytes, removed };
}

async function room(p) {
  const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
  if (quota - usage < p.video.reduce((n, x) => n + x.data.byteLength, 0) * 1.2) throw new Error('there is not enough space on the disk');
}

// ---------- everything ----------
// The whole play goes to disk piece by piece, each piece follows the one before without a hole. Moments and F8 are marks in it.
let done = -Infinity, playing = true, now = {}, seen = [];
const piece = () => Math.min(90, cached.minutes * 45) * 1e6; // well below what is kept in memory
/** Writes what lies between `done` and `to`. Resolves with the clip, or null if there was next to nothing. */
function piecemeal(p, to) {
  const from = Math.max(done, p?.video[0]?.at ?? Infinity), video = p ? p.video.filter((x) => x.at >= from && x.at < to) : [];
  if (video.length) done = to;
  while (video.length && !video[0].key) video.shift();
  if (!video.length || video.at(-1).at - video[0].at < 3e6) return Promise.resolve(null);
  const end = video.at(-1).at, noted = seen.filter((m) => m.at <= end + 1e6), part = { ...p, video, audio: [...p.audio] };
  seen = seen.filter((m) => m.at > end + 1e6);
  const kills = noted.filter((m) => m.event === 'kill' || m.event === 'headshot').length;
  const written = busyWith(async () => {
    await room(part);
    const clip = await save(part, noted, { source: p.source, ...p.info, ...now, auto: true, event: 'play', kills });
    const { removed } = await tidy(cached.limitGb);
    new BroadcastChannel('clips').postMessage('new');
    return { ...clip, removed };
  });
  written.catch((e) => port.postMessage({ failed: `Not saved: ${e.message}` }));
  return written;
}
const busyWith = (work) => { const w = busy.then(work); busy = w.catch(() => {}); return w; };
function rest() {
  const clip = piecemeal(parts.at(-1), Infinity);
  done = parts.at(-1)?.video.at(-1)?.at + 1 || done;
  return clip.then((c) => { if (!c) throw new Error('nothing new since the last clip'); return c; });
}
function everything(p, m) {
  if (!playing) { done = m.at; return; }
  if (p.video.length > 1 && m.at - p.video.at(-2).at > 1.5e6) { piecemeal(p, m.at); return; } // the picture stood still, that is left out
  if (m.key && m.at - Math.max(done, p.video[0].at) >= piece()) piecemeal(p, m.at);
}

// ---------- moments ----------
// A moment becomes a short clip: some seconds before and after it. Moments close together share one clip.
const BEFORE = { build: 10, death: 10, down: 10, revive: 12, respawn: 1, capture: 10 }, AFTER = { capture: 6, respawn: 10, death: 4, down: 4, revive: 6, revived: 6 };
const LONGEST = 60e6, NEAR = 10e6;
const RANK = ['capture', 'headshot', 'kill', 'revived', 'revive', 'defuse', 'heal', 'assist', 'build', 'deliver', 'death', 'down', 'respawn', 'shooting'];
let pending = null;
/** `lasted`: how many seconds it took, for being revived the time on the ground. The clip then starts before the hit. */
function moment({ what, at, stats, lasted = 0 }) {
  const from = at - Math.min((BEFORE[what] ?? 10) + lasted, 39) * 1e6, to = at + (AFTER[what] ?? 6) * 1e6;
  if (pending && from <= pending.to + NEAR && to - pending.from <= LONGEST) {
    pending.to = Math.max(pending.to, to); pending.marks.push({ at, event: what }); pending.stats = stats;
    return;
  }
  const floor = pending ? Math.min(pending.to, at) : -Infinity;
  if (pending) { pending.to = floor; keep(); }
  pending = { from: Math.max(from, floor), to, marks: [{ at, event: what }], stats };
}
/** Cuts the pending moment out of memory now and writes it when the disk is free. */
function keep() {
  const { from, to, marks: noted, stats } = pending;
  pending = null;
  const pieces = [];
  for (const p of parts) {
    if (!p.video.length || !noted.some((m) => m.at >= p.video[0].at && m.at <= p.video.at(-1).at + 1e6)) continue;
    let a = 0;
    for (let i = 0; i < p.video.length && p.video[i].at <= from; i++) if (p.video[i].key) a = i;
    // The game draws nothing while it loads. A clip begins after such a standstill, not with a frozen picture.
    for (let i = a + 1; i < p.video.length && p.video[i].at <= noted[0].at + 1e6; i++) if (p.video[i].key && p.video[i].at - p.video[i - 1].at > 1.5e6) a = i;
    const b = p.video.findIndex((x) => x.at > to);
    const video = p.video.slice(a, b < 0 ? undefined : b);
    if (video.length && video.at(-1).at - video[0].at >= 2e6) pieces.push({ ...p, video, audio: [...p.audio] });
  }
  const names = noted.map((m) => m.event), event = RANK.find((r) => names.includes(r));
  const kills = names.filter((n) => n === 'kill' || n === 'headshot').length;
  busy = busy.then(async () => {
    for (const p of pieces) {
      await room(p);
      const start = p.video[0].at; // a moment right at the end of a standstill lies just before the first picture
      await save(p, noted.map((m) => (m.at < start && m.at > start - 1e6 ? { ...m, at: start } : m)), { source: p.source, ...p.info, ...stats, auto: true, event, kills });
      port.postMessage({ kept: event });
    }
    await tidy(cached.limitGb);
    if (pieces.length) new BroadcastChannel('clips').postMessage('new');
  }).catch((e) => port.postMessage({ failed: `Moment not saved: ${e.message}` }));
}

function take(m) {
  if (m.kind === 'moment') { if (cached.mode === 'all') seen.push({ at: m.at, event: m.what }); else moment(m); return; }
  if (m.kind === 'now') {
    now = m.stats;
    if (playing && !m.playing) rest().catch(() => {});
    playing = m.playing;
    return;
  }
  if (m.kind === 'end') { if (pending) keep(); if (cached.mode === 'all' && playing) rest().catch(() => {}); return; }
  if (m.kind === 'begin') { parts.push({ id: m.id, source: m.source, video: [], audio: [], info: {} }); parts = parts.filter((p, i) => p.video.length || i === parts.length - 1); return; }
  if (m.kind === 'mark') { (cached.mode === 'all' ? seen : marks).push({ at: m.at }); return; }
  if (m.kind === 'measured') {
    localStorage.setItem('measured', JSON.stringify(m.result));
    writeSettings({ ...readSettings(), ...m.how });
    cached = readSettings();
    port.postMessage({ settings: cached });
    return;
  }
  if (m.kind === 'save') {
    if (cached.mode === 'all') { rest().then((saved) => port.postMessage({ saved }), (e) => port.postMessage({ failed: `Not saved: ${e.message}` })); return; }
    busy = busy.then(() => write(m.stats)).then((saved) => port.postMessage({ saved }), (e) => port.postMessage({ failed: `Not saved: ${e.message}` }));
    return;
  }
  const p = parts.find((x) => x.id === m.id);
  if (!p) return;
  if (m.kind === 'info') { p.info = m.info; return; }
  if (m.config) p[`${m.kind}Config`] = m.config;
  if (m.kind === 'video') {
    if (!p.video.length && !m.key) return;
    p.video.push(m);
    if (pending && m.at > pending.to + NEAR) keep();
    if (cached.mode === 'all') everything(p, m);
    if (m.key) forget();
  } else if (m.kind === 'audio') p.audio.push(m);
}

addEventListener('message', (e) => {
  if (port || e.source !== parent || e.data !== 'recorder' || !e.ports[0]) return;
  port = e.ports[0];
  port.onmessage = ({ data }) => take(data);
  port.postMessage({ settings: cached });
});
addEventListener('storage', () => { cached = readSettings(); port?.postMessage({ settings: cached }); });
