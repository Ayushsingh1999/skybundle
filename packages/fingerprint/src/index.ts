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

  const combined = sources.map((s) => `${s.file}:${s.hash}`).join('\n');
  return {
    platform,
    fingerprint: `sha256:${sha256(combined)}`,
    sources,
  };
}
