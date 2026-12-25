import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256, type Platform } from '@skybundle/core';

export interface FingerprintSource {
  file: string;
  hash: string;
}

export interface NativeFingerprintResult {
  platform: Platform;
  fingerprint: string;
  sources: FingerprintSource[];
}

const PLATFORM_FILES: Record<Platform, string[]> = {
  ios: [
    'ios/Podfile.lock',
    'ios/Podfile',
    'ios/Package.resolved',
  ],
  android: [
    'android/build.gradle',
    'android/build.gradle.kts',
    'android/app/build.gradle',
    'android/app/build.gradle.kts',
    'android/settings.gradle',
    'android/settings.gradle.kts',
    'android/gradle.lockfile',
  ],
};

/**
 * Computes a deterministic native fingerprint for the given React Native
 * project root and platform.
 */
export function computeNativeFingerprint(
  projectRoot: string,
  platform: Platform,
): NativeFingerprintResult {
  const candidates = PLATFORM_FILES[platform];
  const sources: FingerprintSource[] = [];

  for (const relPath of candidates) {
    const absPath = join(projectRoot, relPath);
    if (existsSync(absPath)) {
      const content = readFileSync(absPath);
      sources.push({
        file: relPath,
        hash: sha256(content),
      });
    }
  }

  // Best-effort autolinked native module list via `react-native config`
  if (existsSync(join(projectRoot, 'package.json'))) {
    try {
      const raw = execFileSync('npx', ['--no-install', 'react-native', 'config'], {
        cwd: projectRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
        shell: process.platform === 'win32',
      });
      const parsed = JSON.parse(raw) as { dependencies?: Record<string, unknown> };
      if (parsed.dependencies) {
        const depKeys = Object.keys(parsed.dependencies).sort();
        sources.push({
          file: 'react-native-config:dependencies',
          hash: sha256(JSON.stringify(depKeys)),
        });
      }
    } catch {
      // Not an RN project or CLI unavailable; lockfile hashes still apply
    }
  }

  const combined = sources.map((s) => `${s.file}:${s.hash}`).join('\n');
  return {
    platform,
    fingerprint: `sha256:${sha256(combined)}`,
    sources,
  };
}
