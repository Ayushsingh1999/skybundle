import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { computeNativeFingerprint } from './index.js';

describe('@skybundle/fingerprint', () => {
  it('computes deterministic iOS fingerprints and detects native changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skybundle-fp-'));
    try {
      mkdirSync(join(dir, 'ios'), { recursive: true });
      writeFileSync(join(dir, 'ios/Podfile.lock'), 'PODS:\n  - React (0.76.0)\n');

      const first = computeNativeFingerprint(dir, 'ios');
      const second = computeNativeFingerprint(dir, 'ios');
      assert.equal(first.fingerprint, second.fingerprint);
      assert.equal(first.sources.length, 1);

      writeFileSync(join(dir, 'ios/Podfile.lock'), 'PODS:\n  - React (0.76.1)\n');
      const changed = computeNativeFingerprint(dir, 'ios');
      assert.notEqual(first.fingerprint, changed.fingerprint);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
