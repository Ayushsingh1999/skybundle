import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyBinaryPatch,
  canonicalize,
  createBinaryPatch,
  createBundleArchive,
  extractBundleArchive,
  generateSigningKeyPair,
  getRolloutBucket,
  isDeviceInRollout,
  satisfiesRange,
  sha256,
  signManifest,
  verifyManifest,
  type UpdateManifest,
} from './index.js';

describe('@skybundle/core', () => {
  const sampleManifest: UpdateManifest = {
    schemaVersion: 1,
    updateId: 'upd_01TEST',
    channel: 'production',
    createdAt: '2026-12-24T00:00:00Z',
    target: {
      platform: 'ios',
      appVersionRange: '>=2.4.0 <2.5.0',
      nativeFingerprint: 'sha256:abc123',
    },
    rollout: {
      percentage: 50,
      mandatory: false,
    },
    artifacts: {
      full: {
        url: 'https://cdn.example.com/bundle.tar.zst',
        sha256: sha256('bundle-bytes'),
        sizeBytes: 12,
      },
      patches: [],
    },
  };

  it('canonicalizes objects deterministically regardless of key order', () => {
    const a = canonicalize({ b: 2, a: { d: 4, c: 3 } });
    const b = canonicalize({ a: { c: 3, d: 4 }, b: 2 });
    assert.equal(a, b);
  });

  it('signs and verifies manifests with Ed25519 and rejects tampering', () => {
    const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
    const signed = signManifest(sampleManifest, privateKeyPem);

    assert.ok(signed.signature.startsWith('ed25519:'));
    assert.equal(verifyManifest(signed, publicKeyPem), true);

    const tampered = {
      ...signed,
      rollout: { ...signed.rollout, percentage: 100 },
    };
    assert.equal(verifyManifest(tampered, publicKeyPem), false);
  });

  it('buckets devices deterministically for rollouts', () => {
    const bucketA = getRolloutBucket('device-123', 'upd_01TEST');
    const bucketB = getRolloutBucket('device-123', 'upd_01TEST');
    assert.equal(bucketA, bucketB);
    assert.ok(bucketA >= 0 && bucketA < 100);

    assert.equal(isDeviceInRollout('device-123', 'upd_01TEST', 0), false);
    assert.equal(isDeviceInRollout('device-123', 'upd_01TEST', 100), true);
  });

  it('evaluates semver ranges accurately', () => {
    assert.equal(satisfiesRange('2.4.3', '>=2.4.0 <2.5.0'), true);
    assert.equal(satisfiesRange('2.5.0', '>=2.4.0 <2.5.0'), false);
    assert.equal(satisfiesRange('1.3.2', '^1.2.0'), true);
    assert.equal(satisfiesRange('2.0.0', '^1.2.0'), false);
    assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
    assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
    assert.equal(satisfiesRange('3.0.0', '1.0.0 || >=2.5.0'), true);
    assert.equal(satisfiesRange('invalid', '*'), false);
  });

  it('creates and applies SKYPATCH1 binary diffs accurately', () => {
    const oldBundle = Buffer.from(
      'A'.repeat(2000) + 'console.log("v1");' + 'B'.repeat(2000),
      'utf8',
    );
    const newBundle = Buffer.from(
      'A'.repeat(2000) + 'console.log("v2-patched");' + 'B'.repeat(2000),
      'utf8',
    );
    const patch = createBinaryPatch(oldBundle, newBundle);
    assert.ok(patch.byteLength < newBundle.byteLength);
    const reconstructed = applyBinaryPatch(oldBundle, patch);
    assert.equal(reconstructed.equals(newBundle), true);
  });

  it('packs and extracts SKYARC1 bundle+assets archives accurately', () => {
    const archive = createBundleArchive([
      { path: 'index.android.bundle', data: Buffer.from('console.log("app");') },
      { path: 'drawable-mdpi/logo.png', data: Buffer.from([137, 80, 78, 71]) },
    ]);
    const extracted = extractBundleArchive(archive);
    assert.equal(extracted.length, 2);
    assert.equal(extracted[0].path, 'index.android.bundle');
    assert.equal(extracted[1].path, 'drawable-mdpi/logo.png');
    assert.deepEqual(extracted[1].data, Buffer.from([137, 80, 78, 71]));
  });
});
