import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  getBootState(): Promise<{
    activeSlot: string;
    activeUpdateId: string;
    nativeFingerprint: string;
    rolledBackFrom: string;
  }>;
  markHealthy(): Promise<void>;
  stageBundle(
    bundlePath: string,
    updateId: string,
    nativeFingerprint: string,
  ): Promise<boolean>;
  verifyAndDownloadBundle(
    url: string,
    expectedSha256: string,
    updateId: string,
    nativeFingerprint: string,
    canonicalPayload: string,
    signature: string,
  ): Promise<boolean>;
  verifyAndApplyUpdate(
    fullUrl: string,
    fullSha256: string,
    patchUrl: string,
    patchSha256: string,
    updateId: string,
    nativeFingerprint: string,
    canonicalPayload: string,
    signature: string,
  ): Promise<boolean>;
  reloadApp(): Promise<void>;
  clearUpdates(): Promise<void>;
}

export default TurboModuleRegistry.get<Spec>('SkyBundle');
