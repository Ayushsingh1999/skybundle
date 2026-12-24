import { createElement, useEffect, type ComponentType } from 'react';
import NativeSkyBundle from './NativeSkyBundle.js';

export type RollbackReason =
  | 'SIGNATURE_INVALID'
  | 'NATIVE_MISMATCH'
  | 'PATCH_FAILED'
  | 'CRASH_LOOP_DETECTED';

export type SkyBundleLifecycleEvent =
  | { type: 'checking' }
  | { type: 'downloading'; updateId: string }
  | { type: 'verifying'; updateId: string }
  | { type: 'staged'; updateId: string }
  | { type: 'healthy'; updateId: string }
  | { type: 'rollback'; updateId: string; reason: RollbackReason }
  | { type: 'error'; message: string };

export interface SkyBundleConfig {
  serverUrl: string;
  channel?: string;
  deviceId?: string;
  appVersion?: string;
  platform?: 'ios' | 'android';
  /** Stability window in ms before automatically marking the update healthy. */
  stabilityWindowMs?: number;
}

export interface BootState {
  activeSlot: 'embedded' | 'slot_a' | 'slot_b';
  activeUpdateId: string;
  nativeFingerprint: string;
  rolledBackFrom: string;
}

export interface ManifestPayload {
  schemaVersion: 1;
  updateId: string;
  channel: string;
  createdAt: string;
  target: {
    platform: 'ios' | 'android';
    appVersionRange: string;
    nativeFingerprint: string;
  };
  rollout: {
    percentage: number;
    mandatory: boolean;
  };
  artifacts: {
    full: {
      url: string;
      sha256: string;
      sizeBytes: number;
    };
    patches: Array<{
      baseUpdateId: string;
      url: string;
      sha256: string;
      sizeBytes: number;
    }>;
  };
  signature: string;
}

export interface UpdateCheckResult {
  available: boolean;
  updateId?: string;
  mandatory?: boolean;
  manifest?: ManifestPayload;
}

type Listener = (event: SkyBundleLifecycleEvent) => void;
const listeners = new Set<Listener>();
let stabilityTimer: ReturnType<typeof setTimeout> | null = null;

function emit(event: SkyBundleLifecycleEvent): void {
  for (const listener of listeners) {
    listener(event);
  }
}

function canonicalize(value: unknown): string {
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

async function sendTelemetry(
  config: SkyBundleConfig,
  updateId: string,
  event: 'downloaded' | 'applied' | 'healthy' | 'rolled_back',
  reason?: string,
): Promise<void> {
  if (!updateId) return;
  try {
    await fetch(`${config.serverUrl.replace(/\/$/, '')}/telemetry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        updateId,
        deviceId: config.deviceId ?? 'anonymous',
        platform: config.platform ?? 'ios',
        event,
        reason,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch {
    // Telemetry is best-effort and must never crash the app
  }
}

export const SkyBundle = {
  addListener(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  async getBootState(): Promise<BootState> {
    if (!NativeSkyBundle) {
      return {
        activeSlot: 'embedded',
        activeUpdateId: '',
        nativeFingerprint: '',
        rolledBackFrom: '',
      };
    }
    const state = await NativeSkyBundle.getBootState();
    return state as BootState;
  },

  async markHealthy(config?: SkyBundleConfig): Promise<void> {
    if (stabilityTimer) {
      clearTimeout(stabilityTimer);
      stabilityTimer = null;
    }
    const state = await SkyBundle.getBootState();
    await NativeSkyBundle?.markHealthy();
    if (state.activeUpdateId) {
      emit({ type: 'healthy', updateId: state.activeUpdateId });
      if (config) {
        await sendTelemetry(config, state.activeUpdateId, 'healthy');
      }
    }
  },

  startStabilityWindow(config?: SkyBundleConfig): () => void {
    const windowMs = config?.stabilityWindowMs ?? 10_000;
    if (stabilityTimer) {
      clearTimeout(stabilityTimer);
    }

    // Report crash-loop rollback from previous boot if detected
    void SkyBundle.getBootState().then((state) => {
      if (state.rolledBackFrom) {
        emit({
          type: 'rollback',
          updateId: state.rolledBackFrom,
          reason: 'CRASH_LOOP_DETECTED',
        });
        if (config) {
          void sendTelemetry(
            config,
            state.rolledBackFrom,
            'rolled_back',
            'CRASH_LOOP_DETECTED',
          );
        }
      }
    });

    stabilityTimer = setTimeout(() => {
      void SkyBundle.markHealthy(config);
    }, windowMs);

    return () => {
      if (stabilityTimer) {
        clearTimeout(stabilityTimer);
        stabilityTimer = null;
      }
    };
  },

  async checkForUpdate(config: SkyBundleConfig): Promise<UpdateCheckResult> {
    emit({ type: 'checking' });
    const bootState = await SkyBundle.getBootState();
    const channel = config.channel ?? 'production';
    const params = new URLSearchParams({
      platform: config.platform ?? 'ios',
      channel,
      appVersion: config.appVersion ?? '1.0.0',
      fingerprint: bootState.nativeFingerprint,
      deviceId: config.deviceId ?? 'anonymous',
      currentUpdateId: bootState.activeUpdateId,
    });
    const url = `${config.serverUrl.replace(/\/$/, '')}/check?${params.toString()}`;

    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (response.status === 304 || response.status === 204) {
      return { available: false };
    }
    if (!response.ok) {
      throw new Error(`SkyBundle check failed with status ${response.status}`);
    }
    const manifest = (await response.json()) as ManifestPayload;
    if (!manifest?.updateId || manifest.updateId === bootState.activeUpdateId) {
      return { available: false };
    }
    return {
      available: true,
      updateId: manifest.updateId,
      mandatory: manifest.rollout?.mandatory ?? false,
      manifest,
    };
  },

  /**
   * Verifies the manifest Ed25519 signature natively, attempts a SKYPATCH1
   * differential patch if a matching baseUpdateId exists (with automatic
   * fallback to full bundle download + HTTP Range resume), verifies SHA-256,
   * stages into the inactive A/B slot, and reports telemetry.
   */
  async downloadAndApply(
    config: SkyBundleConfig,
    manifest: ManifestPayload,
  ): Promise<boolean> {
    if (!NativeSkyBundle) return false;
    emit({ type: 'downloading', updateId: manifest.updateId });

    const bootState = await SkyBundle.getBootState();
    const matchingPatch = manifest.artifacts.patches?.find(
      (p) => p.baseUpdateId === bootState.activeUpdateId,
    );

    const { signature, ...unsigned } = manifest;
    const canonicalPayload = canonicalize(unsigned);

    emit({ type: 'verifying', updateId: manifest.updateId });
    const ok = await NativeSkyBundle.verifyAndApplyUpdate(
      manifest.artifacts.full.url,
      manifest.artifacts.full.sha256,
      matchingPatch?.url ?? '',
      matchingPatch?.sha256 ?? '',
      manifest.updateId,
      manifest.target.nativeFingerprint,
      canonicalPayload,
      signature,
    );

    if (ok) {
      emit({ type: 'staged', updateId: manifest.updateId });
      await sendTelemetry(config, manifest.updateId, 'applied');
    } else {
      emit({
        type: 'rollback',
        updateId: manifest.updateId,
        reason: 'SIGNATURE_INVALID',
      });
      await sendTelemetry(
        config,
        manifest.updateId,
        'rolled_back',
        'SIGNATURE_INVALID',
      );
    }

    return ok;
  },

  async clearUpdates(): Promise<void> {
    await NativeSkyBundle?.clearUpdates();
  },

  async reloadApp(): Promise<void> {
    await NativeSkyBundle?.reloadApp();
  },

  /**
   * Higher-Order Component to wrap your root App/RootLayout component.
   * Automatically starts the stability window, checks for updates, downloads
   * & verifies them, and reloads immediately if `reloadOnForceUpdate` is true
   * and the update is mandatory.
   */
  wrap<P extends Record<string, unknown>>(
    options: SkyBundleConfig & {
      reloadOnForceUpdate?: boolean;
      onError?: (error: Error) => void;
      onUpdateProcessCompleted?: (result: {
        updated: boolean;
        updateId?: string;
      }) => void;
    },
  ) {
    return function wrapComponent(WrappedComponent: ComponentType<P>): ComponentType<P> {
      return function SkyBundleWrapper(props: P) {
        useEffect(() => {
          const cancelTimer = SkyBundle.startStabilityWindow(options);
          SkyBundle.checkForUpdate(options)
            .then(async (res) => {
              if (res.available && res.manifest) {
                const ok = await SkyBundle.downloadAndApply(options, res.manifest);
                options.onUpdateProcessCompleted?.({
                  updated: ok,
                  updateId: res.updateId,
                });
                if (ok && res.mandatory && options.reloadOnForceUpdate) {
                  await SkyBundle.reloadApp();
                }
              } else {
                options.onUpdateProcessCompleted?.({ updated: false });
              }
            })
            .catch((err) => {
              options.onError?.(err instanceof Error ? err : new Error(String(err)));
            });
          return cancelTimer;
        }, []);

        return createElement(WrappedComponent, props);
      };
    };
  },
};
