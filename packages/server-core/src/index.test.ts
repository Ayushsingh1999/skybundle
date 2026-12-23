import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  generateSigningKeyPair,
  sha256,
  signManifest,
  type SignedManifest,
  type UpdateManifest,
} from '@skybundle/core';
import {
  createSkyBundleHandler,
  type MetadataAdapter,
  type TelemetryEvent,
  type UpdateStats,
} from './index.js';

function createMemoryAdapter(): MetadataAdapter {
  const manifests: SignedManifest[] = [];
  const stats = new Map<string, UpdateStats>();

  return {
    async listManifests(query) {
      return manifests
        .filter(
          (m) =>
            m.target.platform === query.platform &&
            m.channel === query.channel &&
            m.target.nativeFingerprint === query.nativeFingerprint,
        )
        .reverse();
    },
    async saveManifest(manifest) {
      manifests.push(manifest);
    },
    async haltRollout(updateId) {
      for (const m of manifests) {
        if (m.updateId === updateId) {
          m.rollout.percentage = 0;
        }
      }
    },
    async recordTelemetry(event: TelemetryEvent) {
      const current = stats.get(event.updateId) ?? { totalApplied: 0, rolledBack: 0 };
      if (event.event === 'applied') current.totalApplied += 1;
      if (event.event === 'rolled_back') current.rolledBack += 1;
      stats.set(event.updateId, current);
      return current;
    },
  };
}

describe('@skybundle/server-core', () => {
  it('publishes signed manifests, serves /check, and auto-halts on rollback spikes', async () => {
    const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
    const handler = createSkyBundleHandler({
      metadata: createMemoryAdapter(),
      adminToken: 'secret-token',
      publicKeyPem,
      autoHalt: { minSamples: 5, maxRollbackRate: 0.2 },
    });

    const baseManifest: UpdateManifest = {
      schemaVersion: 1,
      updateId: 'upd_100',
      channel: 'production',
      createdAt: '2026-12-24T00:00:00Z',
      target: {
        platform: 'ios',
        appVersionRange: '>=1.0.0 <2.0.0',
        nativeFingerprint: 'sha256:fp1',
      },
      rollout: { percentage: 100, mandatory: false },
      artifacts: {
        full: {
          url: 'https://cdn.example.com/upd_100.bundle',
          sha256: sha256('hello'),
          sizeBytes: 5,
        },
        patches: [],
      },
    };

    const signed = signManifest(baseManifest, privateKeyPem);

    // 1. Unauthorized publish is rejected
    const unauth = await handler(
      new Request('http://localhost/publish', {
        method: 'POST',
        body: JSON.stringify(signed),
      }),
    );
    assert.equal(unauth.status, 401);

    // 2. Authorized publish succeeds
    const pub = await handler(
      new Request('http://localhost/publish', {
        method: 'POST',
        headers: { authorization: 'Bearer secret-token' },
        body: JSON.stringify(signed),
      }),
    );
    assert.equal(pub.status, 201);

    // 3. /check returns manifest for matching fingerprint & semver
    const checkOk = await handler(
      new Request(
        'http://localhost/check?platform=ios&channel=production&appVersion=1.2.0&fingerprint=sha256:fp1&deviceId=dev1',
      ),
    );
    assert.equal(checkOk.status, 200);
    const body = (await checkOk.json()) as SignedManifest;
    assert.equal(body.updateId, 'upd_100');

    // 4. /check returns 204 for mismatched fingerprint
    const checkMismatch = await handler(
      new Request(
        'http://localhost/check?platform=ios&channel=production&appVersion=1.2.0&fingerprint=sha256:other&deviceId=dev1',
      ),
    );
    assert.equal(checkMismatch.status, 204);

    // 5. Telemetry spike triggers auto-halt
    for (let i = 0; i < 5; i++) {
      await handler(
        new Request('http://localhost/telemetry', {
          method: 'POST',
          body: JSON.stringify({
            updateId: 'upd_100',
            deviceId: `d${i}`,
            platform: 'ios',
            event: 'applied',
            timestamp: new Date().toISOString(),
          }),
        }),
      );
    }
    const spikeRes = await handler(
      new Request('http://localhost/telemetry', {
        method: 'POST',
        body: JSON.stringify({
          updateId: 'upd_100',
          deviceId: 'd0',
          platform: 'ios',
          event: 'rolled_back',
          reason: 'CRASH_LOOP_DETECTED',
          timestamp: new Date().toISOString(),
        }),
      }),
    );
    assert.equal(spikeRes.status, 200);

    // Need 2nd rollback to exceed 20% (2/5 = 40% > 20%)
    const haltRes = await handler(
      new Request('http://localhost/telemetry', {
        method: 'POST',
        body: JSON.stringify({
          updateId: 'upd_100',
          deviceId: 'd1',
          platform: 'ios',
          event: 'rolled_back',
          reason: 'CRASH_LOOP_DETECTED',
          timestamp: new Date().toISOString(),
        }),
      }),
    );
    const haltJson = (await haltRes.json()) as { halted: boolean };
    assert.equal(haltJson.halted, true);

    // 6. Subsequent /check returns 204 because rollout was halted
    const afterHalt = await handler(
      new Request(
        'http://localhost/check?platform=ios&channel=production&appVersion=1.2.0&fingerprint=sha256:fp1&deviceId=dev1',
      ),
    );
    assert.equal(afterHalt.status, 204);
  });
});
