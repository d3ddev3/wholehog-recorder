import { readSettings, writeSettings, list, file, note, remove, tidy, cut, sweepExports } from './shelf.js';
import { zip } from './zip.js';

const $ = (s, r = document) => r.querySelector(s);
const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const form = $('#settings');

const PICTURE = { sharp: { max: 0, fps: 30 }, smooth: { max: 1920, fps: 60 } };
const pictureOf = (s) => Object.keys(PICTURE).find((k) => PICTURE[k].max === s.max && PICTURE[k].fps === s.fps) || 'other';
function fill() {
  const s = readSettings(); s.picture = pictureOf(s);
  for (const el of form.elements) if (el.type === 'checkbox') el.checked = s[el.name]; else if (el.name) el.value = s[el.name];
  $('#modetext').textContent = s.mode === 'all' ? `Menus and the time after a death are left out. About 6 GB an hour in full size: your ${s.limitGb} GB hold the last ${Math.round(s.limitGb * 9)} minutes or so, older clips are deleted.` : '';
  $('#which').hidden = s.mode !== 'moments';
}
form.addEventListener('change', async () => {
  const s = readSettings();
  for (const el of form.elements) if (el.name) s[el.name] = el.type === 'checkbox' ? el.checked : el.name === 'mode' ? el.value : Number(el.value);
  delete s.picture;
  Object.assign(s, PICTURE[form.elements.picture.value]);
  writeSettings(s); fill();
  await tidy(s.limitGb); draw();
});

function nameOf(clip) {
  const d = new Date(clip.made), two = (n) => String(n).padStart(2, '0');
  return `wholehog-${clip.scene || clip.event || 'clip'}-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.mp4`;
}

// Saves every clip in one zip file, so the browser asks at most once where to put it. One file per 3.9 GB, more does not fit into a plain zip.
// The clips leave the extension only after the browser has reported the file as complete, present and of the full size.
const DOWNLOADS = { permissions: ['downloads'] };
function finished(id) {
  return new Promise((done, failed) => {
    const look = async () => {
      const [d] = await chrome.downloads.search({ id });
      if (!d || d.state === 'interrupted') { stop(); failed(new Error(d?.error === 'USER_CANCELED' ? 'saving was cancelled' : d?.error || 'the download is gone')); }
      else if (d.state === 'complete') { stop(); done(d); }
    };
    const changed = (x) => { if (x.id === id) look(); };
    const timer = setInterval(look, 1000);
    const stop = () => { clearInterval(timer); chrome.downloads.onChanged.removeListener(changed); };
    chrome.downloads.onChanged.addListener(changed);
    look();
  });
}
const MOST = 3.9e9;
async function moveAll() {
  const button = $('#moveall'), text = $('#movetext');
  if (!(await chrome.permissions.request(DOWNLOADS))) { text.textContent = 'Without the permission you can still use Download on each clip.'; return; }
  button.disabled = true;
  const clips = await list(), groups = [], names = new Set();
  let size = Infinity, moved = 0, where = '';
  for (const c of clips) { if (size + c.bytes * 1.01 > MOST) { groups.push([]); size = 0; } groups.at(-1).push(c); size += c.bytes * 1.01; }
  try {
    for (const group of groups) {
      const files = [], clean = [];
      let url = '';
      try {
        for (const clip of group) {
          let blob = await file(clip.id);
          if (clip.scene) { const c = await cut(clip, 0, Infinity); blob = c.blob; clean.push(c.done); } // writes the scene into the file
          if (blob.size < clip.bytes * 0.95) throw new Error('a clip is not complete');
          let name = nameOf(clip);
          for (let n = 2; names.has(name); n++) name = nameOf(clip).replace('.mp4', `-${n}.mp4`);
          names.add(name); files.push({ name, blob, made: clip.made });
        }
        const all = await zip(files, (i) => { text.textContent = `Preparing ${moved + i + 1} of ${clips.length}. Please keep this page open.`; });
        text.textContent = `Saving ${mb(all.size)}. Please keep this page open.`;
        url = URL.createObjectURL(all);
        const saved = await finished(await chrome.downloads.download({ url, filename: `wholehog/${nameOf({ made: Date.now(), scene: `${group.length}-clips` }).replace('.mp4', '.zip')}`, conflictAction: 'uniquify', saveAs: false }));
        const [now] = await chrome.downloads.search({ id: saved.id });
        if (!now.exists || now.fileSize !== all.size) throw new Error('the file is not complete');
        where = now.filename;
      } finally { URL.revokeObjectURL(url); for (const done of clean) await done(); }
      for (const clip of group) { await remove(clip.id); moved++; }
    }
    text.textContent = moved ? `${moved} clips are now in ${where}. Right-click it and choose Extract to get the videos.` : 'There are no clips.';
  } catch (e) { text.textContent = `Stopped: ${e.message}. ${moved ? `${moved} of ${clips.length} clips are in ${where}, the rest is` : 'All clips are'} still here.`; }
  button.disabled = false;
  draw();
}
$('#moveall').onclick = moveAll;

// Pictures are loaded only for clips that come into view, there can be hundreds.
const nearby = new IntersectionObserver((list) => { for (const x of list) if (x.isIntersecting) { nearby.unobserve(x.target); x.target.load(); } }, { rootMargin: '300px' });

function card(clip) {
  const el = $('#card').content.firstElementChild.cloneNode(true);
  const length = clip.seconds;
  let from = 0, to = length, video = null, url = null;
  const made = new Date(clip.made);
  $('.when', el).textContent = made.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  $('.size', el).textContent = `${Math.round(length)} s, ${mb(clip.bytes)}`;
  $('.tech', el).textContent = `${clip.size}, ${clip.source === 'tab' ? 'with' : 'no'} HUD, ${clip.card ? 'graphics card' : 'processor'} (${(clip.codec || '?').split('.')[0]}), game ran at ${clip.gameFps || '?'} fps, ${clip.dropped} dropped`;
  const range = () => { $('.range', el).textContent = `${from.toFixed(1)} to ${to.toFixed(1)} s, about ${mb((clip.bytes * (to - from)) / length)}`; };
  range();
  // A still from just before the mark, so a black clip can be told from a good one at a glance.
  const m = clip.marks.at(-1), screen = $('.screen', el);
  video = document.createElement('video');
  video.preload = 'metadata'; video.muted = true;
  video.addEventListener('loadedmetadata', () => { video.currentTime = Math.max(0, m ? m.at - 1 : length / 2); }, { once: true });
  video.addEventListener('error', () => { $('.range', el).textContent = 'This browser cannot play the clip, but you can still download it.'; });
  $('.event', el).textContent = clip.kills > 1 ? `${clip.kills} kills` : clip.event || '';
  el.load = () => file(clip.id).then((f) => { url = URL.createObjectURL(f); video.src = url; screen.prepend(video); }, () => {});
  nearby.observe(el);
  $('.play', el).onclick = (e) => {
    e.currentTarget.remove();
    video.controls = true; video.muted = false; video.volume = 0.5;
    video.currentTime = Math.max(0, m && !clip.auto ? m.at - 12 : 0);
    video.play().catch(() => {});
  };
  $('.from', el).onclick = () => { if (video && video.currentTime < to) { from = video.currentTime; range(); } };
  $('.to', el).onclick = () => { if (video && video.currentTime > from) { to = video.currentTime; range(); } };
  const scene = $('.scene', el); scene.value = clip.scene;
  scene.onchange = () => { clip.scene = scene.value; note(clip); };
  const keep = $('.keep', el); keep.checked = clip.keep;
  keep.onchange = () => { clip.keep = keep.checked; note(clip); };
  const get = $('.get', el);
  get.onclick = async () => {
    get.disabled = true;
    try {
      const { blob, done } = await cut(clip, from, to);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = nameOf(clip);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); done(); }, 60000);
    } catch (e) { $('.range', el).textContent = `That did not work: ${e.message}`; }
    get.disabled = false;
  };
  const drop = $('.drop', el);
  drop.onclick = async () => {
    if (drop.textContent === 'Delete') { drop.textContent = 'Really delete?'; setTimeout(() => { drop.textContent = 'Delete'; }, 3000); return; }
    if (url) URL.revokeObjectURL(url);
    await remove(clip.id); el.remove(); space();
  };
  return el;
}

async function space() {
  const clips = await list(), used = clips.reduce((n, c) => n + c.bytes, 0), limit = readSettings().limitGb;
  $('#space').textContent = `${clips.length} clips, ${mb(used)} of ${limit} GB. Above that the oldest are deleted, except those set to Keep.`;
  return clips;
}
async function draw() {
  for (const v of document.querySelectorAll('video')) URL.revokeObjectURL(v.src);
  const clips = await space(), main = $('#clips');
  if (clips.length) main.replaceChildren(...clips.map(card));
  else { const p = document.createElement('p'); p.textContent = 'No clips yet. Play, or press F8 in the game.'; main.replaceChildren(p); }
}
new BroadcastChannel('clips').onmessage = draw;
// What this computer's graphics card can encode, for whoever helps with a problem.
async function cardFacts() {
  const kinds = { 'H.264': ['avc1.640034', 'avc1.640033', 'avc1.64002a'], HEVC: ['hvc1.1.6.L156.B0'], AV1: ['av01.0.13M.08'] }, lines = [];
  for (const [width, height] of [[1920, 1080], [2560, 1310]]) for (const framerate of [30, 60]) {
    const can = [];
    for (const [name, codecs] of Object.entries(kinds)) for (const codec of codecs) {
      const r = await VideoEncoder.isConfigSupported({ codec, width, height, framerate, bitrate: 16e6, hardwareAcceleration: 'prefer-hardware' }).catch(() => ({}));
      if (r.supported) { can.push(name); break; }
    }
    lines.push(`${width}x${height} at ${framerate}: ${can.join(', ') || 'nothing'}`);
  }
  $('#card-facts').textContent = `Version ${chrome.runtime.getManifest().version}. The graphics card can record: ${lines.join('. ')}.`;
}
cardFacts();
function measured() {
  const m = JSON.parse(localStorage.getItem('measured') || 'null');
  const name = (r) => `${r.way === 'copy' ? 'copy' : 'direct'} ${r.max || 'full size'}, ${r.fps} fps`;
  $('#measured').textContent = m
    ? `Test at ${m.canvas}: ${m.free} without recording. ${m.rows.map((r, i) => `${name(r)}: game ${r.game}, recorded ${r.got}, ${r.card ? 'graphics card' : 'processor'} ${r.codec.split('.')[0]} ${r.format}${r.black ? ', black' : ''}${r.error ? `, error ${r.error}` : ''}${i === m.best ? ' (chosen)' : ''}`).join('. ')}.`
    : 'Not tested yet. Press Shift+F9 in the game.';
}
measured();
addEventListener('storage', () => { measured(); fill(); });
const TAB = { permissions: ['tabCapture'] };
async function grantState() {
  const on = await chrome.permissions.contains(TAB);
  $('#grant').textContent = on ? 'Lock again' : 'Unlock Alt+H';
  $('#granttext').textContent = on
    ? 'Alt+H works without a question. Only the tab with the game is recorded.'
    : 'The browser asks once and speaks of all websites, it has no narrower wording. The extension still records only the tab with the game. Without unlocking, F9 does the same and asks each time.';
}
$('#grant').onclick = async () => {
  if ($('#grant').textContent === 'Lock again') await chrome.permissions.remove(TAB); else await chrome.permissions.request(TAB);
  grantState();
};
grantState();
fill(); draw(); sweepExports();
