import { deflateRawSync, inflateRawSync } from 'node:zlib';

const MAGIC = Buffer.from('SKYPATCH1', 'ascii');
const OP_COPY = 0x01;
const OP_DATA = 0x02;
const BLOCK_SIZE = 64;

/**
 * Creates a gzipped SKYPATCH1 binary diff from `oldBuf` to `newBuf`.
 * Uses a 64-byte block index for fast O(N) delta encoding with zero native deps.
 */
export function createBinaryPatch(oldBuf: Buffer, newBuf: Buffer): Buffer {
  const index = new Map<string, number>();
  for (let i = 0; i + BLOCK_SIZE <= oldBuf.length; i += BLOCK_SIZE) {
    const key = oldBuf.subarray(i, i + BLOCK_SIZE).toString('base64');
    if (!index.has(key)) {
      index.set(key, i);
    }
  }

  const chunks: Buffer[] = [];
  const header = Buffer.alloc(MAGIC.length + 4);
  MAGIC.copy(header, 0);
  header.writeUInt32BE(newBuf.length, MAGIC.length);
  chunks.push(header);

  let pos = 0;
  let literalStart = 0;

  const flushLiteral = (end: number) => {
    const len = end - literalStart;
    if (len <= 0) return;
    const op = Buffer.alloc(5 + len);
    op.writeUInt8(OP_DATA, 0);
    op.writeUInt32BE(len, 1);
    newBuf.copy(op, 5, literalStart, end);
    chunks.push(op);
    literalStart = end;
  };

  while (pos + BLOCK_SIZE <= newBuf.length) {
    const key = newBuf.subarray(pos, pos + BLOCK_SIZE).toString('base64');
    const matchOffset = index.get(key);
    if (matchOffset !== undefined) {
      flushLiteral(pos);
      let matchLen = BLOCK_SIZE;
      while (
        pos + matchLen < newBuf.length &&
        matchOffset + matchLen < oldBuf.length &&
        newBuf[pos + matchLen] === oldBuf[matchOffset + matchLen]
      ) {
        matchLen++;
      }
      const op = Buffer.alloc(9);
      op.writeUInt8(OP_COPY, 0);
      op.writeUInt32BE(matchOffset, 1);
      op.writeUInt32BE(matchLen, 5);
      chunks.push(op);
      pos += matchLen;
      literalStart = pos;
    } else {
      pos++;
    }
  }

  flushLiteral(newBuf.length);
  return deflateRawSync(Buffer.concat(chunks));
}

/**
 * Applies a raw-deflated SKYPATCH1 binary diff to `oldBuf` and returns the reconstructed buffer.
 */
export function applyBinaryPatch(oldBuf: Buffer, compressedPatch: Buffer): Buffer {
  const patch = inflateRawSync(compressedPatch);
  if (patch.length < MAGIC.length + 4) {
    throw new Error('Invalid SKYPATCH1 header');
  }
  if (!patch.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid SKYPATCH1 magic');
  }

  const targetLen = patch.readUInt32BE(MAGIC.length);
  const out = Buffer.allocUnsafe(targetLen);
  let p = MAGIC.length + 4;
  let outPos = 0;

  while (p < patch.length) {
    const op = patch.readUInt8(p++);
    if (op === OP_COPY) {
      const oldOffset = patch.readUInt32BE(p);
      const len = patch.readUInt32BE(p + 4);
      p += 8;
      if (oldOffset + len > oldBuf.length || outPos + len > targetLen) {
        throw new Error('SKYPATCH1 COPY out of bounds');
      }
      oldBuf.copy(out, outPos, oldOffset, oldOffset + len);
      outPos += len;
    } else if (op === OP_DATA) {
      const len = patch.readUInt32BE(p);
      p += 4;
      if (p + len > patch.length || outPos + len > targetLen) {
        throw new Error('SKYPATCH1 DATA out of bounds');
      }
      patch.copy(out, outPos, p, p + len);
      p += len;
      outPos += len;
    } else {
      throw new Error(`Unknown SKYPATCH1 opcode: ${op}`);
    }
  }

  if (outPos !== targetLen) {
    throw new Error(`SKYPATCH1 length mismatch: expected ${targetLen}, got ${outPos}`);
  }
  return out;
}
