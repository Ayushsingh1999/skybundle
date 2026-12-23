import NativeSkyBundle from './NativeSkyBundle.js';

export type RollbackReason =
  | 'SIGNATURE_INVALID'
  | 'NATIVE_MISMATCH'
  | 'PATCH_FAILED'
  | 'CRASH_LOOP_DETECTED';

export interface SkyBundleConfig {
  serverUrl: string;
  channel?: string;
  /** Stability window in ms before automatically marking the update healthy. */
  stabilityWindowMs?: number;
}

export interface BootState {
  activeSlot: 'embedded' | 'slot_a' | 'slot_b';
  activeUpdateId: string;
  nativeFingerprint: string;
  rolledBackFrom: string;
}

export interface UpdateCheckResult {
  available: boolean;
  updateId?: string;
  mandatory?: boolean;
}

let stabilityTimer: ReturnType<typeof setTimeout> | null = null;

export const SkyBundle = {
  /**
   * Returns the current native boot state (active slot, updateId, rollback info).
   */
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

  /**
   * Confirms the current OTA bundle is healthy, clearing the crash-loop watchdog.
   */
  async markHealthy(): Promise<void> {
    if (stabilityTimer) {
      clearTimeout(stabilityTimer);
      stabilityTimer = null;
    }
    await NativeSkyBundle?.markHealthy();
  },

  /**
   * Starts the two-phase stability timer that automatically calls markHealthy()
   * if the app survives `stabilityWindowMs` (default 10s) without crashing.
   */
  startStabilityWindow(stabilityWindowMs = 10_000): () => void {
    if (stabilityTimer) {
      clearTimeout(stabilityTimer);
    }
    stabilityTimer = setTimeout(() => {
      void SkyBundle.markHealthy();
    }, stabilityWindowMs);

    return () => {
      if (stabilityTimer) {
        clearTimeout(stabilityTimer);
        stabilityTimer = null;
      }
    };
  },

  async checkForUpdate(config: SkyBundleConfig): Promise<UpdateCheckResult> {
    const bootState = await SkyBundle.getBootState();
    const channel = config.channel ?? 'production';
    const url = `${config.serverUrl.replace(/\/$/, '')}/check?channel=${encodeURIComponent(channel)}&fingerprint=${encodeURIComponent(bootState.nativeFingerprint)}&currentUpdateId=${encodeURIComponent(bootState.activeUpdateId)}`;

    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (response.status === 304 || response.status === 204) {
      return { available: false };
    }
    if (!response.ok) {
      throw new Error(`SkyBundle check failed with status ${response.status}`);
    }
    const manifest = (await response.json()) as {
      updateId: string;
      rollout?: { mandatory?: boolean };
    };
    if (!manifest?.updateId || manifest.updateId === bootState.activeUpdateId) {
      return { available: false };
    }
    return {
      available: true,
      updateId: manifest.updateId,
      mandatory: manifest.rollout?.mandatory ?? false,
    };
  },

  async clearUpdates(): Promise<void> {
    await NativeSkyBundle?.clearUpdates();
  },
};
