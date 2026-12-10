import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export class ZipError extends Error {}

export interface ZipEntryInfo {
  name: string;
  size: number;
  sha256: string;
  isDirectory: boolean;
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalBytes: number;
}

function readAt(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  let off = 0;
  while (off < len) {
    const n = readSync(fd, b, off, len - off, pos + off);
    if (n === 0) throw new ZipError('Unexpected end of archive.');
    off += n;
  }
  return b;
}

/** Validate an archive entry name: relative, no traversal, no drive letters, no NUL. */
export function unsafeEntryReason(name: string): string | null {
  if (name.length === 0) return 'empty name';
  if (name.includes('\0')) return 'NUL in name';
  if (name.includes('\\')) return 'backslash in name';
  if (name.startsWith('/')) return 'absolute path';
  if (/^[A-Za-z]:/.test(name)) return 'drive letter';
  if (name.split('/').some((s) => s === '..')) return 'path traversal';
  return null;
}

/**
 * Read a ZIP's central directory and hash every entry's uncompressed content in memory-bounded
 * fashion. Never extracts to disk. Rejects encrypted, zip64, symlink, unsafe or duplicate entries,
 * and enforces entry-count and total-uncompressed-size limits (zip-bomb guard).
 */
export function hashZipEntries(path: string, limits: ZipLimits, onFile?: (name: string, data: Buffer) => void): ZipEntryInfo[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size < 22) throw new ZipError('Not a ZIP archive (too small).');
    const tailLen = Math.min(size, 65_557);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('End of central directory not found (not a ZIP or corrupted).');
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('ZIP64 archives are not supported.');
    if (total > limits.maxEntries) throw new ZipError(`Archive has ${total} entries (limit ${limits.maxEntries}).`);
    if (cdOffset + cdSize > size) throw new ZipError('Central directory out of bounds.');
    const cd = readAt(fd, cdOffset, cdSize);
    const out: ZipEntryInfo[] = [];
    const seen = new Set<string>();
    let totalBytes = 0;
    let p = 0;
    for (let n = 0; n < total; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError('Corrupted central directory.');
      const madeBy = cd.readUInt16LE(p + 4) >> 8;
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const compSize = cd.readUInt32LE(p + 20);
      const uncompSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const extAttr = cd.readUInt32LE(p + 38);
      const localOff = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1');
      p += 46 + nameLen + extraLen + commentLen;

      const reason = unsafeEntryReason(name);
      if (reason) throw new ZipError(`Unsafe entry name ${JSON.stringify(name)}: ${reason}.`);
      const key = name.normalize('NFC').toLowerCase();
      if (seen.has(key)) throw new ZipError(`Duplicate entry ${JSON.stringify(name)}.`);
      seen.add(key);
      if (flags & 0x1) throw new ZipError(`Encrypted entry ${JSON.stringify(name)} is not supported.`);
      const unixMode = madeBy === 3 ? extAttr >>> 16 : 0;
      if ((unixMode & 0o170000) === 0o120000) throw new ZipError(`Symlink entry ${JSON.stringify(name)} is not allowed.`);
      const isDirectory = name.endsWith('/');
      if (isDirectory) {
        out.push({ name, size: 0, sha256: '', isDirectory });
        continue;
      }
      totalBytes += uncompSize;
      if (totalBytes > limits.maxTotalBytes) throw new ZipError(`Uncompressed size exceeds ${limits.maxTotalBytes} bytes (possible archive bomb).`);
      const lh = readAt(fd, localOff, 30);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw new ZipError(`Bad local header for ${JSON.stringify(name)}.`);
      const dataStart = localOff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      if (dataStart + compSize > size) throw new ZipError(`Entry ${JSON.stringify(name)} out of bounds.`);
      const comp = readAt(fd, dataStart, compSize);
      let data: Buffer;
      if (method === 0) data = comp;
      else if (method === 8) {
        try {
          data = inflateRawSync(comp, { maxOutputLength: Math.max(1, uncompSize) });
        } catch (e) {
          throw new ZipError(`Cannot inflate ${JSON.stringify(name)}: ${(e as Error).message}`);
        }
      } else throw new ZipError(`Unsupported compression method ${method} for ${JSON.stringify(name)}.`);
      if (data.length !== uncompSize) throw new ZipError(`Size mismatch for ${JSON.stringify(name)}.`);
      onFile?.(name, data);
      out.push({ name, size: data.length, sha256: createHash('sha256').update(data).digest('hex'), isDirectory: false });
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

/** Minimal ZIP writer (stored entries) — used by tests and the demo to build fixtures. */
export function buildZip(entries: Array<{ name: string; data: Buffer | string }>): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (b: Buffer): number => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x800, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
