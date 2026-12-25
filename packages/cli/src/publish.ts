import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  createBinaryPatch,
  createBundleArchive,
  sha256,
  signManifest,
  type ArchiveEntry,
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
  bundlePath?: string;
  entryFile?: string;
  appVersionRange: string;
  channel?: string;
  rolloutPercentage?: number;
  mandatory?: boolean;
  message?: string;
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

  let tempBuildDir: string | null = null;
  let absBundle: string;
  if (opts.bundlePath) {
    absBundle = resolve(opts.cwd, opts.bundlePath);
  } else {
    tempBuildDir = mkdtempSync(join(tmpdir(), 'skybundle-build-'));
    const outName = opts.platform === 'ios' ? 'main.jsbundle' : 'index.android.bundle';
    absBundle = join(tempBuildDir, outName);
    execFileSync(
      'npx',
      [
        '--no-install',
        'react-native',
        'bundle',
        '--platform',
        opts.platform,
        '--dev',
        'false',
        '--entry-file',
        opts.entryFile ?? 'index.js',
        '--bundle-output',
        absBundle,
        '--assets-dest',
        tempBuildDir,
      ],
      { cwd: opts.cwd, stdio: 'inherit', shell: process.platform === 'win32' },
    );
  }

  function collectArchiveEntries(rootDir: string, dir = rootDir): ArchiveEntry[] {
    const out: ArchiveEntry[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectArchiveEntries(rootDir, full));
      } else if (entry.isFile()) {
        out.push({
          path: relative(rootDir, full).replace(/\\/g, '/'),
          data: readFileSync(full),
        });
      }
    }
    return out;
  }

  try {
    if (!existsSync(absBundle)) {
      throw new Error(`Bundle file not found: ${absBundle}`);
    }
    let bundleBytes: Buffer;
    if (tempBuildDir) {
      const entries = collectArchiveEntries(tempBuildDir);
      bundleBytes = entries.length > 1 ? createBundleArchive(entries) : readFileSync(absBundle);
    } else {
      bundleBytes = readFileSync(absBundle);
    }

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
    message: opts.message,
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
  } finally {
    if (tempBuildDir) {
      rmSync(tempBuildDir, { recursive: true, force: true });
    }
  }
}
