import { deflateRawSync, inflateRawSync } from 'node:zlib';

const MAGIC = Buffer.from('SKYARC1', 'ascii');

export interface ArchiveEntry {
  /** Relative POSIX path inside the slot directory (e.g. "index.android.bundle", "drawable-mdpi/icon.png") */
  path: string;
  data: Buffer;
}

/**
 * Packs a JS bundle and its static assets into a raw-deflated SKYARC1 archive.
 * Zero external dependencies; natively extractable on iOS, Android, and Node.
 */
export function createBundleArchive(entries: ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = [];
  const header = Buffer.alloc(MAGIC.length + 4);
  MAGIC.copy(header, 0);
  header.writeUInt32BE(entries.length, MAGIC.length);
  chunks.push(header);

  for (const entry of entries) {
    const normalized = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) {
      throw new Error(`Invalid archive entry path: ${entry.path}`);
    }
    const pathBuf = Buffer.from(normalized, 'utf8');
    const entryHeader = Buffer.alloc(2 + pathBuf.length + 4);
    entryHeader.writeUInt16BE(pathBuf.length, 0);
    pathBuf.copy(entryHeader, 2);
    entryHeader.writeUInt32BE(entry.data.length, 2 + pathBuf.length);
    chunks.push(entryHeader, entry.data);
  }

  return deflateRawSync(Buffer.concat(chunks));
}

/**
 * Extracts a raw-deflated SKYARC1 archive into ArchiveEntry items.
 */
export function extractBundleArchive(compressed: Buffer): ArchiveEntry[] {
  const raw = inflateRawSync(compressed);
  if (raw.length < MAGIC.length + 4 || !raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid SKYARC1 archive');
  }

  const count = raw.readUInt32BE(MAGIC.length);
  let pos = MAGIC.length + 4;
  const entries: ArchiveEntry[] = [];

  for (let i = 0; i < count; i++) {
    if (pos + 2 > raw.length) throw new Error('Truncated SKYARC1 entry path length');
    const pathLen = raw.readUInt16BE(pos);
    pos += 2;
    if (pos + pathLen + 4 > raw.length) throw new Error('Truncated SKYARC1 entry header');
    const relPath = raw.subarray(pos, pos + pathLen).toString('utf8');
    pos += pathLen;
    if (!relPath || relPath.includes('..')) {
      throw new Error(`Unsafe SKYARC1 path: ${relPath}`);
    }
    const dataLen = raw.readUInt32BE(pos);
    pos += 4;
    if (pos + dataLen > raw.length) throw new Error('Truncated SKYARC1 entry data');
    const data = raw.subarray(pos, pos + dataLen);
    pos += dataLen;
    entries.push({ path: relPath, data });
  }

  return entries;
}
