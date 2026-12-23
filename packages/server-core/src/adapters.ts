import type { Platform, SignedManifest } from '@skybundle/core';

export type TelemetryEventType =
  | 'downloaded'
  | 'applied'
  | 'healthy'
  | 'rolled_back';

export interface TelemetryEvent {
  updateId: string;
  deviceId: string;
  platform: Platform;
  event: TelemetryEventType;
  reason?: string;
  timestamp: string;
}

export interface UpdateStats {
  totalApplied: number;
  rolledBack: number;
}

export interface StorageAdapter {
  putObject(key: string, data: Uint8Array): Promise<string>;
  getObject(key: string): Promise<Uint8Array | null>;
}

export interface MetadataAdapter {
  listManifests(query: {
    platform: Platform;
    channel: string;
    nativeFingerprint: string;
  }): Promise<SignedManifest[]>;
  saveManifest(manifest: SignedManifest): Promise<void>;
  haltRollout(updateId: string, reason: string): Promise<void>;
  recordTelemetry(event: TelemetryEvent): Promise<UpdateStats>;
}
