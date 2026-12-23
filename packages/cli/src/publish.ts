import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createBinaryPatch,
  sha256,
  signManifest,
  type PatchArtifact,
  type Platform,
  type UpdateManifest,
} from '@skybundle/core';
import { computeNativeFingerprint } from '@skybundle/fingerprint';
import type { SkyBundleCliConfig } from './config.js';

export interface PublishOptions {
  cwd: string;
  config: SkyBundleCliConfig;
  platform: Platform;
  bundlePath: string;
  appVersionRange: string;
  channel?: string;
  rolloutPercentage?: number;
  mandatory?: boolean;
  expectedFingerprint?: string;
  force?: boolean;
  baseBundlePath?: string;
  baseUpdateId?: string;
}

export interface PublishResult {
  updateId: string;
  nativeFingerprint: string;
  bundleUrl: string;
  patchCount: number;
}

export async function runPublish(opts: PublishOptions): Promise<PublishResult> {
  const fpResult = computeNativeFingerprint(opts.cwd, opts.platform);

  // Native Fingerprint CI Guardrail
  if (
    opts.expectedFingerprint &&
    opts.expectedFingerprint !== fpResult.fingerprint &&
    !opts.force
  ) {
    throw new Error(
      `Native fingerprint mismatch!\n  Expected: ${opts.expectedFingerprint}\n  Actual:   ${fpResult.fingerprint}\nAn OTA update cannot be safely applied to existing binaries. Pass --force to override.`,
    );
  }

  const absBundle = resolve(opts.cwd, opts.bundlePath);
  if (!existsSync(absBundle)) {
    throw new Error(`Bundle file not found: ${absBundle}`);
  }
  const bundleBytes = readFileSync(absBundle);

  const absPrivKey = resolve(opts.cwd, opts.config.privateKeyPath);
  if (!existsSync(absPrivKey)) {
    throw new Error(`Private key not found: ${absPrivKey}. Run "skybundle keygen" first.`);
  }
  const privateKeyPem = readFileSync(absPrivKey, 'utf8');

  const updateId = `upd_${Date.now()}_${randomBytes(4).toString('hex')}`;
  const bundleKey = `${updateId}.bundle`;
  const bundleUrl = `${opts.config.serverUrl}/bundles/${bundleKey}`;

  const uploadRes = await fetch(bundleUrl, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${opts.config.adminToken ?? ''}`,
      'content-type': 'application/octet-stream',
    },
    body: bundleBytes,
  });
  if (!uploadRes.ok) {
    throw new Error(`Failed to upload bundle: ${uploadRes.status} ${await uploadRes.text()}`);
  }

  const patches: PatchArtifact[] = [];
  if (opts.baseBundlePath && opts.baseUpdateId) {
    const absBase = resolve(opts.cwd, opts.baseBundlePath);
    if (!existsSync(absBase)) {
      throw new Error(`Base bundle file not found: ${absBase}`);
    }
    const baseBytes = readFileSync(absBase);
    const patchBytes = createBinaryPatch(baseBytes, bundleBytes);
    const patchKey = `${opts.baseUpdateId}_${updateId}.skypatch`;
    const patchUrl = `${opts.config.serverUrl}/bundles/${patchKey}`;

    const patchUpload = await fetch(patchUrl, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${opts.config.adminToken ?? ''}`,
        'content-type': 'application/octet-stream',
      },
      body: patchBytes,
    });
    if (!patchUpload.ok) {
      throw new Error(`Failed to upload patch: ${patchUpload.status} ${await patchUpload.text()}`);
    }
    patches.push({
      baseUpdateId: opts.baseUpdateId,
      url: patchUrl,
      sha256: sha256(patchBytes),
      sizeBytes: patchBytes.byteLength,
    });
  }

  const manifest: UpdateManifest = {
    schemaVersion: 1,
    updateId,
    channel: opts.channel ?? opts.config.channel,
    createdAt: new Date().toISOString(),
    target: {
      platform: opts.platform,
      appVersionRange: opts.appVersionRange,
      nativeFingerprint: fpResult.fingerprint,
    },
    rollout: {
      percentage: opts.rolloutPercentage ?? 100,
      mandatory: opts.mandatory ?? false,
    },
    artifacts: {
      full: {
        url: bundleUrl,
        sha256: sha256(bundleBytes),
        sizeBytes: bundleBytes.byteLength,
      },
      patches,
    },
  };

  const signed = signManifest(manifest, privateKeyPem);
  const pubRes = await fetch(`${opts.config.serverUrl}/publish`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${opts.config.adminToken ?? ''}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(signed),
  });
  if (!pubRes.ok) {
    throw new Error(`Failed to publish manifest: ${pubRes.status} ${await pubRes.text()}`);
  }

  return {
    updateId,
    nativeFingerprint: fpResult.fingerprint,
    bundleUrl,
    patchCount: patches.length,
  };
}
