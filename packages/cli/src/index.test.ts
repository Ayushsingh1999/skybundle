import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { generateSigningKeyPair, type SignedManifest } from '@skybundle/core';
import { createSkyBundleHandler, type MetadataAdapter } from '@skybundle/server-core';
import { runPublish } from './publish.js';
import { runRollback } from './rollback.js';

describe('skybundle cli', () => {
  it('enforces native fingerprint guardrail, publishes signed manifest, and rolls back', async () => {
    const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
    const manifests: SignedManifest[] = [];
    const bundles = new Map<string, Buffer>();

    const metadata: MetadataAdapter = {
      async listManifests(q) {
        return manifests
          .filter(
            (m) =>
              m.target.platform === q.platform &&
              m.channel === q.channel &&
              m.target.nativeFingerprint === q.nativeFingerprint,
          )
          .reverse();
      },
      async saveManifest(m) {
        manifests.push(m);
      },
      async haltRollout(updateId) {
        for (const m of manifests) {
          if (m.updateId === updateId) m.rollout.percentage = 0;
        }
      },
      async recordTelemetry() {
        return { totalApplied: 0, rolledBack: 0 };
      },
    };

    const handler = createSkyBundleHandler({
      metadata,
      adminToken: 'test-token',
      publicKeyPem,
    });

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.startsWith('/bundles/') && req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        bundles.set(url.pathname, Buffer.concat(chunks));
        res.writeHead(201).end('ok');
        return;
      }
      const chunks: Buffer[] = [];
      if (req.method !== 'GET') {
        for await (const c of req) chunks.push(c as Buffer);
      }
      const webRes = await handler(
        new Request(`http://127.0.0.1${url.pathname}${url.search}`, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        }),
      );
      res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
      res.end(Buffer.from(await webRes.arrayBuffer()));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const serverUrl = `http://127.0.0.1:${addr.port}`;

    const workDir = mkdtempSync(join(tmpdir(), 'skybundle-cli-'));
    try {
      mkdirSync(join(workDir, 'ios'), { recursive: true });
      writeFileSync(join(workDir, 'ios/Podfile.lock'), 'PODS:\n  - React (0.76.0)\n');
      writeFileSync(join(workDir, 'main.jsbundle'), 'console.log("skybundle");');
      writeFileSync(join(workDir, 'skybundle.private.key'), privateKeyPem);

      const config = {
        serverUrl,
        channel: 'production',
        publicKeyPath: './skybundle.public.pem',
        privateKeyPath: './skybundle.private.key',
        adminToken: 'test-token',
      };

      // 1. Guardrail rejects mismatched native fingerprint
      await assert.rejects(
        runPublish({
          cwd: workDir,
          config,
          platform: 'ios',
          bundlePath: './main.jsbundle',
          appVersionRange: '>=1.0.0',
          expectedFingerprint: 'sha256:wrong-fingerprint',
        }),
        /Native fingerprint mismatch/,
      );

      // 2. Valid publish uploads bundle + signed manifest + patch
      writeFileSync(join(workDir, 'base.jsbundle'), 'console.log("base");');
      const res = await runPublish({
        cwd: workDir,
        config,
        platform: 'ios',
        bundlePath: './main.jsbundle',
        appVersionRange: '>=1.0.0',
        baseBundlePath: './base.jsbundle',
        baseUpdateId: 'upd_base_0',
      });
      assert.ok(res.updateId.startsWith('upd_'));
      assert.equal(res.patchCount, 1);
      assert.equal(manifests.length, 1);
      assert.equal(manifests[0].artifacts.patches.length, 1);
      assert.equal(bundles.size, 2);

      // 3. Rollback halts the release
      await runRollback(config, res.updateId);
      assert.equal(manifests[0].rollout.percentage, 0);
    } finally {
      server.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
