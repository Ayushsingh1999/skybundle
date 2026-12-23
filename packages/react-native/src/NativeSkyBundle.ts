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
  clearUpdates(): Promise<void>;
}

export default TurboModuleRegistry.get<Spec>('SkyBundle');
