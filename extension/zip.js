// Puts many clips into one file without copying them: the result only points at the clips on disk. Nothing is compressed, video gains nothing from it.
const TABLE = (() => {
  const t = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; t[0][i] = c; }
  for (let i = 0; i < 256; i++) for (let k = 1; k < 8; k++) t[k][i] = (t[k - 1][i] >>> 8) ^ t[0][t[k - 1][i] & 255];
  return t;
})();
async function checksum(blob) {
  const [a, b, c, d, e, f, g, h] = TABLE;
  let crc = 0xffffffff;
  for (let at = 0; at < blob.size; at += 8e6) {
    const x = new Uint8Array(await blob.slice(at, at + 8e6).arrayBuffer());
    let i = 0;
    for (; i + 8 <= x.length; i += 8) {
      crc = h[(x[i] ^ crc) & 255] ^ g[x[i + 1] ^ ((crc >>> 8) & 255)] ^ f[x[i + 2] ^ ((crc >>> 16) & 255)] ^ e[x[i + 3] ^ (crc >>> 24)] ^ d[x[i + 4]] ^ c[x[i + 5]] ^ b[x[i + 6]] ^ a[x[i + 7]];
    }
    for (; i < x.length; i++) crc = (crc >>> 8) ^ a[(crc ^ x[i]) & 255];
  }
  return ~crc >>> 0;
}
function numbers(...list) { // [value, bytes], little end first
  const out = new DataView(new ArrayBuffer(list.reduce((n, [, size]) => n + size, 0)));
  let at = 0;
  for (const [v, size] of list) { if (size === 4) out.setUint32(at, v, true); else out.setUint16(at, v, true); at += size; }
  return out.buffer;
}
/** `files`: [{ name, blob, made }], together below 4 GB. */
export async function zip(files, step = () => {}) {
  const parts = [], index = [];
  let at = 0, indexSize = 0;
  for (const [i, { name, blob, made }] of files.entries()) {
    step(i);
    const n = new TextEncoder().encode(name), d = new Date(made);
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), day = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const about = [[20, 2], [0x800, 2], [0, 2], [time, 2], [day, 2], [await checksum(blob), 4], [blob.size, 4], [blob.size, 4], [n.length, 2], [0, 2]];
    parts.push(numbers([0x04034b50, 4], ...about), n, blob);
    index.push(numbers([0x02014b50, 4], [20, 2], ...about, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), n);
    at += 30 + n.length + blob.size; indexSize += 46 + n.length;
  }
  return new Blob([...parts, ...index, numbers([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [indexSize, 4], [at, 4], [0, 2])], { type: 'application/zip' });
}
