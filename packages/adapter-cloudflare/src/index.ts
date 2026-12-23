import type { SignedManifest } from '@skybundle/core';
import {
  createSkyBundleHandler,
  type MetadataAdapter,
  type TelemetryEvent,
  type UpdateStats,
} from '@skybundle/server-core';

export interface CloudflareR2Bucket {
  put(key: string, value: ArrayBuffer | Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

export interface CloudflareD1Database {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T = unknown>(): Promise<{ results: T[] }>;
      first<T = unknown>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
}

export interface CloudflareEnv {
  BUNDLES: CloudflareR2Bucket;
  DB: CloudflareD1Database;
  SKYBUNDLE_ADMIN_TOKEN: string;
  SKYBUNDLE_PUBLIC_KEY?: string;
}

export function createCloudflareWorker() {
  return {
    async fetch(request: Request, env: CloudflareEnv): Promise<Response> {
      const url = new URL(request.url);

      if (url.pathname.startsWith('/bundles/')) {
        const key = url.pathname.replace(/^\/bundles\//, '');
        if (request.method === 'PUT') {
          if (request.headers.get('authorization') !== `Bearer ${env.SKYBUNDLE_ADMIN_TOKEN}`) {
            return new Response('Unauthorized', { status: 401 });
          }
          const buf = await request.arrayBuffer();
          await env.BUNDLES.put(key, buf);
          return new Response(JSON.stringify({ ok: true, key }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (request.method === 'GET') {
          const obj = await env.BUNDLES.get(key);
          if (!obj) return new Response('Not found', { status: 404 });
          return new Response(await obj.arrayBuffer(), {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'cache-control': 'public, max-age=31536000, immutable',
            },
          });
        }
      }

      const metadata: MetadataAdapter = {
        async listManifests(query) {
          const { results } = await env.DB.prepare(
            `SELECT manifest_json FROM manifests
             WHERE platform = ? AND channel = ? AND native_fingerprint = ?
             ORDER BY created_at DESC LIMIT 20`,
          )
            .bind(query.platform, query.channel, query.nativeFingerprint)
            .all<{ manifest_json: string }>();
          return results.map((r) => JSON.parse(r.manifest_json) as SignedManifest);
        },
        async saveManifest(manifest) {
          await env.DB.prepare(
            `INSERT INTO manifests (update_id, platform, channel, native_fingerprint, created_at, manifest_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              manifest.updateId,
              manifest.target.platform,
              manifest.channel,
              manifest.target.nativeFingerprint,
              manifest.createdAt,
              JSON.stringify(manifest),
            )
            .run();
        },
        async haltRollout(updateId) {
          const row = await env.DB.prepare(
            `SELECT manifest_json FROM manifests WHERE update_id = ?`,
          )
            .bind(updateId)
            .first<{ manifest_json: string }>();
          if (!row) return;
          const manifest = JSON.parse(row.manifest_json) as SignedManifest;
          manifest.rollout.percentage = 0;
          await env.DB.prepare(
            `UPDATE manifests SET manifest_json = ? WHERE update_id = ?`,
          )
            .bind(JSON.stringify(manifest), updateId)
            .run();
        },
        async recordTelemetry(event: TelemetryEvent): Promise<UpdateStats> {
          await env.DB.prepare(
            `INSERT INTO telemetry (update_id, device_id, platform, event, reason, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              event.updateId,
              event.deviceId,
              event.platform,
              event.event,
              event.reason ?? null,
              event.timestamp,
            )
            .run();

          const applied = await env.DB.prepare(
            `SELECT COUNT(*) as c FROM telemetry WHERE update_id = ? AND event = 'applied'`,
          )
            .bind(event.updateId)
            .first<{ c: number }>();
          const rolledBack = await env.DB.prepare(
            `SELECT COUNT(*) as c FROM telemetry WHERE update_id = ? AND event = 'rolled_back'`,
          )
            .bind(event.updateId)
            .first<{ c: number }>();

          return {
            totalApplied: applied?.c ?? 0,
            rolledBack: rolledBack?.c ?? 0,
          };
        },
      };

      const handler = createSkyBundleHandler({
        metadata,
        adminToken: env.SKYBUNDLE_ADMIN_TOKEN,
        publicKeyPem: env.SKYBUNDLE_PUBLIC_KEY,
      });

      return handler(request);
    },
  };
}
