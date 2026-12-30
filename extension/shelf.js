// The clips on disk: one mp4 and one json each, in the extension's own storage.
import { Output, Mp4OutputFormat, StreamTarget, EncodedVideoPacketSource, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, Input, BlobSource, MP4 } from './mediabunny.min.mjs';

export const DEFAULTS = {
  mode: 'moments', // or 'all': the whole play, or 'f8': only by key
  m_kill: true, m_revive: true, m_capture: true, m_defuse: true, m_assist: false, m_heal: false, m_build: true, m_deliver: true, m_death: true, m_respawn: false, m_shooting: true,
  form: 6, auto: true, sound: true, minutes: 2, way: 'copy', max: 0, fps: 30, limitGb: 5,
};
export const readSettings = () => {
  const s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('settings') || '{}') };
  if (s.form < 4) Object.assign(s, { way: 'copy', max: 0, fps: 30 }); // from before 1.4
  if (s.form < 5) Object.assign(s, { m_assist: false, m_heal: false, m_respawn: false }); // from before 2.2: too many dull clips
  if (s.form < 6 && s.moments === false) s.mode = 'f8'; // from before 2.3
  delete s.moments;
  s.form = DEFAULTS.form;
  return s;
};
export const writeSettings = (s) => localStorage.setItem('settings', JSON.stringify(s));

const folder = () => navigator.storage.getDirectory();
const tag = (marks) => JSON.stringify({ app: 'wholehog', marks });
const SHORT = { avc1: 'avc', avc3: 'avc', hvc1: 'hevc', hev1: 'hevc', av01: 'av1', vp09: 'vp9', mp4a: 'aac', opus: 'opus' };

export async function list() {
  const dir = await folder(), found = [];
  for await (const name of dir.keys()) {
    if (!name.endsWith('.json')) continue;
    try { found.push(JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text())); } catch { /* half written */ }
  }
  return found.sort((a, b) => b.made - a.made);
}
export const file = async (id) => (await (await folder()).getFileHandle(`${id}.mp4`)).getFile();
export async function note(clip) {
  const w = await (await (await folder()).getFileHandle(`${clip.id}.json`, { create: true })).createWritable();
  await w.write(JSON.stringify(clip)); await w.close();
}
export async function remove(id) {
  const dir = await folder();
  for (const end of ['json', 'mp4']) await dir.removeEntry(`${id}.${end}`).catch(() => {});
}
/** Deletes clips until the rest fits: first the oldest that were saved by themselves, then the oldest saved by hand. Kept clips and the newest one stay. */
export async function tidy(limitGb) {
  const clips = await list();
  let total = clips.reduce((n, c) => n + c.bytes, 0), removed = 0;
  const old = clips.slice(1).reverse();
  for (const c of [...old.filter((x) => x.auto), ...old.filter((x) => !x.auto)]) {
    if (total <= limitGb * 1e9) break;
    if (c.keep) continue;
    await remove(c.id); total -= c.bytes; removed++;
  }
  // mp4 files without details are left over from a save that was cut off
  const known = new Set((await list()).map((c) => `${c.id}.mp4`)), dir = await folder();
  for await (const name of dir.keys()) if (name.endsWith('.mp4') && !known.has(name) && Date.now() - Number(name.split('-')[0]) > 6e5) await dir.removeEntry(name).catch(() => {});
  return { removed, total };
}
export async function sweepExports() {
  const dir = await folder();
  for await (const name of dir.keys()) if (name.startsWith('export-')) await dir.removeEntry(name).catch(() => {});
}

async function mux(target, video, audio, marks) {
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const v = new EncodedVideoPacketSource(SHORT[video.config.codec.slice(0, 4)]);
  out.addVideoTrack(v);
  const a = audio?.packets.length ? new EncodedAudioPacketSource(SHORT[audio.config.codec.slice(0, 4)]) : null;
  if (a) out.addAudioTrack(a);
  out.setMetadataTags({ title: 'Whole Hog', comment: tag(marks) });
  await out.start();
  let i = 0, j = 0;
  while (i < video.packets.length || (a && j < audio.packets.length)) {
    const nv = video.packets[i], na = a && audio.packets[j];
    if (nv && (!na || nv.timestamp <= na.timestamp)) { await v.add(nv, i ? undefined : { decoderConfig: video.config }); i++; }
    else { await a.add(na, j ? undefined : { decoderConfig: audio.config }); j++; }
  }
  await out.finalize();
}

/** Writes packets that came from the recorder. Times in microseconds of the page's clock. */
export async function save(part, marks, details) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const zero = part.video[0].at, last = part.video.at(-1);
  const turn = (p, i, all) => new EncodedPacket(new Uint8Array(p.data), p.key ? 'key' : 'delta', (p.at - zero) / 1e6, (all[i + 1] ? all[i + 1].at - p.at : p.duration || 16667) / 1e6);
  const end = last.at + (last.duration || 16667);
  const sound = part.audio.filter((p) => p.at >= zero && p.at < end);
  const inside = marks.filter((m) => m.at >= zero && m.at <= end + 1e6).map((m) => ({ ...m, at: Math.min(Math.round((m.at - zero) / 1e4) / 100, Math.round((end - zero) / 1e4) / 100) }));
  const handle = await (await folder()).getFileHandle(`${id}.mp4`, { create: true });
  const w = await handle.createWritable();
  try {
    await mux(new StreamTarget(w, { chunked: true }),
      { config: part.videoConfig, packets: part.video.map(turn) },
      { config: part.audioConfig, packets: sound.map((p) => new EncodedPacket(new Uint8Array(p.data), 'key', (p.at - zero) / 1e6, p.duration / 1e6)) }, inside);
  } catch (e) { await w.abort().catch(() => {}); await remove(id); throw e; }
  const clip = { id, made: Date.now(), seconds: (end - zero) / 1e6, bytes: (await handle.getFile()).size, marks: inside, scene: '', keep: false, ...details };
  await note(clip);
  return clip;
}

/** A shorter copy without a new encoding, so nothing is lost. Begins at the key frame before `from`. */
export async function cut(clip, from, to) {
  const input = new Input({ source: new BlobSource(await file(clip.id)), formats: [MP4] });
  const vt = await input.getPrimaryVideoTrack(), at = await input.getPrimaryAudioTrack();
  const vs = new EncodedPacketSink(vt), first = (await vs.getKeyPacket(from)) || (await vs.getFirstPacket());
  const zero = first.timestamp;
  const take = async (sink, start) => {
    const got = [];
    for await (const p of sink.packets(start)) {
      if (p.timestamp >= to) break;
      if (p.timestamp >= zero) got.push(p.clone({ timestamp: p.timestamp - zero }));
    }
    return got;
  };
  const video = { config: await vt.getDecoderConfig(), packets: await take(vs, first) };
  let audio = null;
  if (at) { const s = new EncodedPacketSink(at); audio = { config: await at.getDecoderConfig(), packets: await take(s, (await s.getPacket(zero)) || undefined) }; }
  const marks = clip.marks.filter((m) => m.at >= zero && m.at <= to).map((m) => ({ ...m, at: Math.round((m.at - zero) * 100) / 100, ...(clip.scene && { scene: clip.scene }) }));
  const dir = await folder(), name = `export-${clip.id}.tmp`, handle = await dir.getFileHandle(name, { create: true });
  await mux(new StreamTarget(await handle.createWritable(), { chunked: true }), video, audio, marks);
  return { blob: await handle.getFile(), done: () => dir.removeEntry(name).catch(() => {}) };
}
