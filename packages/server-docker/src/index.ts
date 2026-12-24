#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { SignedManifest } from '@skybundle/core';
import {
  createSkyBundleHandler,
  type MetadataAdapter,
  type TelemetryEvent,
  type UpdateStats,
} from '@skybundle/server-core';

const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'skybundle-data');
const ADMIN_TOKEN = process.env.SKYBUNDLE_ADMIN_TOKEN ?? 'dev-admin-token';
const PUBLIC_KEY_PEM = process.env.SKYBUNDLE_PUBLIC_KEY;

mkdirSync(join(DATA_DIR, 'bundles'), { recursive: true });
const MANIFESTS_FILE = join(DATA_DIR, 'manifests.json');
const STATS_FILE = join(DATA_DIR, 'stats.json');

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8');
}

const fileMetadata: MetadataAdapter = {
  async listManifests(query) {
    const all = readJson<SignedManifest[]>(MANIFESTS_FILE, []);
    return all
      .filter(
        (m) =>
          m.target.platform === query.platform &&
          m.channel === query.channel &&
          m.target.nativeFingerprint === query.nativeFingerprint,
      )
      .reverse();
  },
  async saveManifest(manifest) {
    const all = readJson<SignedManifest[]>(MANIFESTS_FILE, []);
    all.push(manifest);
    writeJson(MANIFESTS_FILE, all);
  },
  async haltRollout(updateId) {
    const all = readJson<SignedManifest[]>(MANIFESTS_FILE, []);
    for (const m of all) {
      if (m.updateId === updateId) {
        m.rollout.percentage = 0;
      }
    }
    writeJson(MANIFESTS_FILE, all);
  },
  async recordTelemetry(event: TelemetryEvent) {
    const stats = readJson<Record<string, UpdateStats>>(STATS_FILE, {});
    const current = stats[event.updateId] ?? { totalApplied: 0, rolledBack: 0 };
    if (event.event === 'applied') current.totalApplied += 1;
    if (event.event === 'rolled_back') current.rolledBack += 1;
    stats[event.updateId] = current;
    writeJson(STATS_FILE, stats);
    return current;
  },
};

const handler = createSkyBundleHandler({
  metadata: fileMetadata,
  adminToken: ADMIN_TOKEN,
  publicKeyPem: PUBLIC_KEY_PEM,
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  // Lightweight Web Console UI at GET /
  if (req.method === 'GET' && url.pathname === '/') {
    const manifests = readJson<SignedManifest[]>(MANIFESTS_FILE, []).slice().reverse();
    const stats = readJson<Record<string, UpdateStats>>(STATS_FILE, {});
    const rows = manifests
      .map((m) => {
        const st = stats[m.updateId] ?? { totalApplied: 0, rolledBack: 0 };
        return `<tr><td><code>${m.updateId}</code></td><td>${m.target.platform}</td><td>${m.channel}</td><td>${m.rollout.percentage}%</td><td>${st.totalApplied}</td><td>${st.rolledBack}</td><td>${m.message ?? ''}</td></tr>`;
      })
      .join('');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html><head><title>SkyBundle Console</title><style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:.5rem;text-align:left}</style></head>
<body><h1>SkyBundle Console</h1><p>Active releases &amp; telemetry</p>
<table><thead><tr><th>Update ID</th><th>Platform</th><th>Channel</th><th>Rollout</th><th>Applied</th><th>Rolled Back</th><th>Message</th></tr></thead>
<tbody>${rows || '<tr><td colspan="7">No releases published yet.</td></tr>'}</tbody></table></body></html>`);
    return;
  }

  // Serve & upload bundle artifacts directly from DATA_DIR/bundles
  if (url.pathname.startsWith('/bundles/')) {
    const safeName = url.pathname.replace(/^\/bundles\//, '').replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = join(DATA_DIR, 'bundles', safeName);
    if (req.method === 'PUT') {
      if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) {
        res.writeHead(401).end('Unauthorized');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      writeFileSync(filePath, Buffer.concat(chunks));
      res.writeHead(201).end(JSON.stringify({ ok: true, key: safeName }));
      return;
    }
    if (req.method === 'GET') {
      if (!existsSync(filePath)) {
        res.writeHead(404).end('Not found');
        return;
      }
      const data = readFileSync(filePath);
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(data);
      return;
    }
  }

  const chunks: Buffer[] = [];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    for await (const chunk of req) chunks.push(chunk as Buffer);
  }
  const webReq = new Request(url.toString(), {
    method: req.method,
    headers: req.headers as Record<string, string>,
    body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
  });

  const webRes = await handler(webReq);
  res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
});

server.listen(PORT, () => {
  console.log(`SkyBundle server listening on http://0.0.0.0:${PORT}`);
});
