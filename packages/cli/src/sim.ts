import { createServer } from 'node:http';
import type { SignedManifest } from '@skybundle/core';
import {
  createSkyBundleHandler,
  type MetadataAdapter,
  type TelemetryEvent,
  type UpdateStats,
} from '@skybundle/server-core';

export function startSimServer(port = 8787, adminToken = 'dev-admin-token'): void {
  const manifests: SignedManifest[] = [];
  const bundles = new Map<string, Buffer>();
  const stats = new Map<string, UpdateStats>();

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
    async recordTelemetry(event: TelemetryEvent) {
      const cur = stats.get(event.updateId) ?? { totalApplied: 0, rolledBack: 0 };
      if (event.event === 'applied') cur.totalApplied += 1;
      if (event.event === 'rolled_back') cur.rolledBack += 1;
      stats.set(event.updateId, cur);
      return cur;
    },
  };

  const handler = createSkyBundleHandler({ metadata, adminToken });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    console.log(`[sim] ${req.method} ${url.pathname}${url.search}`);

    if (url.pathname.startsWith('/bundles/')) {
      const key = url.pathname.replace(/^\/bundles\//, '');
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        bundles.set(key, Buffer.concat(chunks));
        res.writeHead(201).end(JSON.stringify({ ok: true, key }));
        return;
      }
      if (req.method === 'GET') {
        const buf = bundles.get(key);
        if (!buf) {
          res.writeHead(404).end('Not found');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(buf);
        return;
      }
    }

    const chunks: Buffer[] = [];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      for await (const c of req) chunks.push(c as Buffer);
    }
    const webRes = await handler(
      new Request(url.toString(), {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      }),
    );
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });

  server.listen(port, () => {
    console.log(`SkyBundle simulator listening on http://localhost:${port}`);
    console.log(`Admin token: ${adminToken}`);
  });
}
