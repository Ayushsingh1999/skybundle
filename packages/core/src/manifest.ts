export type Platform = 'ios' | 'android';

export interface BundleArtifact {
  url: string;
  sha256: string;
  sizeBytes: number;
}

export interface PatchArtifact extends BundleArtifact {
  baseUpdateId: string;
}

export interface UpdateTarget {
  platform: Platform;
  appVersionRange: string;
  nativeFingerprint: string;
}

export interface RolloutConfig {
  /** Percentage of devices eligible (0 to 100). */
  percentage: number;
  mandatory: boolean;
}

export interface UpdateManifest {
  schemaVersion: 1;
  updateId: string;
  channel: string;
  createdAt: string;
  message?: string;
  target: UpdateTarget;
  rollout: RolloutConfig;
  artifacts: {
    full: BundleArtifact;
    patches: PatchArtifact[];
  };
}

export interface SignedManifest extends UpdateManifest {
  /** Ed25519 signature prefixed with "ed25519:" */
  signature: string;
}

/**
 * Deterministic canonical JSON serialization with sorted keys
 * so signatures are identical across platforms.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`);
  return `{${entries.join(',')}}`;
}
