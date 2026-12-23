import {
  isDeviceInRollout,
  satisfiesRange,
  verifyManifest,
  type Platform,
  type SignedManifest,
} from '@skybundle/core';
import type { MetadataAdapter, TelemetryEvent } from './adapters.js';

export interface SkyBundleServerOptions {
  metadata: MetadataAdapter;
  adminToken: string;
  publicKeyPem?: string;
  autoHalt?: {
    minSamples?: number;
    maxRollbackRate?: number;
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

export function createSkyBundleHandler(options: SkyBundleServerOptions) {
  const minSamples = options.autoHalt?.minSamples ?? 20;
  const maxRollbackRate = options.autoHalt?.maxRollbackRate ?? 0.05;

  function isAuthorized(req: Request): boolean {
    const auth = req.headers.get('authorization');
    return auth === `Bearer ${options.adminToken}`;
  }

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const { pathname, searchParams } = url;

    if (req.method === 'GET' && pathname === '/health') {
      return jsonResponse({ ok: true });
    }

    if (req.method === 'GET' && pathname === '/check') {
      const platform = searchParams.get('platform') as Platform | null;
      const channel = searchParams.get('channel') ?? 'production';
      const appVersion = searchParams.get('appVersion') ?? '';
      const nativeFingerprint = searchParams.get('fingerprint') ?? '';
      const deviceId = searchParams.get('deviceId') ?? 'anonymous';
      const currentUpdateId = searchParams.get('currentUpdateId') ?? '';

      if (platform !== 'ios' && platform !== 'android') {
        return jsonResponse({ error: 'Invalid platform' }, 400);
      }

      const candidates = await options.metadata.listManifests({
        platform,
        channel,
        nativeFingerprint,
      });

      const match = candidates.find(
        (m) =>
          m.rollout.percentage > 0 &&
          satisfiesRange(appVersion, m.target.appVersionRange) &&
          isDeviceInRollout(deviceId, m.updateId, m.rollout.percentage),
      );

      if (!match || match.updateId === currentUpdateId) {
        return new Response(null, { status: 204 });
      }

      return jsonResponse(match, 200, {
        'cache-control': 'public, max-age=60, stale-while-revalidate=300',
      });
    }

    if (req.method === 'POST' && pathname === '/publish') {
      if (!isAuthorized(req)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      const manifest = (await req.json()) as SignedManifest;
      if (options.publicKeyPem && !verifyManifest(manifest, options.publicKeyPem)) {
        return jsonResponse({ error: 'Invalid manifest signature' }, 400);
      }
      await options.metadata.saveManifest(manifest);
      return jsonResponse({ ok: true, updateId: manifest.updateId }, 201);
    }

    if (req.method === 'POST' && pathname === '/rollback') {
      if (!isAuthorized(req)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      const body = (await req.json()) as { updateId?: string; reason?: string };
      if (!body.updateId) {
        return jsonResponse({ error: 'Missing updateId' }, 400);
      }
      await options.metadata.haltRollout(
        body.updateId,
        body.reason ?? 'MANUAL_ROLLBACK',
      );
      return jsonResponse({ ok: true, halted: body.updateId });
    }

    if (req.method === 'POST' && pathname === '/telemetry') {
      const event = (await req.json()) as TelemetryEvent;
      if (!event.updateId || !event.event) {
        return jsonResponse({ error: 'Invalid telemetry payload' }, 400);
      }
      const stats = await options.metadata.recordTelemetry(event);
      let halted = false;
      if (
        event.event === 'rolled_back' &&
        stats.totalApplied >= minSamples &&
        stats.rolledBack / stats.totalApplied > maxRollbackRate
      ) {
        await options.metadata.haltRollout(
          event.updateId,
          'AUTO_HALT_ROLLBACK_SPIKE',
        );
        halted = true;
      }
      return jsonResponse({ ok: true, halted });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  };
}
