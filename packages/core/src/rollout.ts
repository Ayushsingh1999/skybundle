import { createHash } from 'node:crypto';

/**
 * Deterministically assigns a device to a rollout bucket (0..99)
 * so the same device never flip-flops across repeated update checks.
 */
export function getRolloutBucket(deviceId: string, updateId: string): number {
  const digest = createHash('sha256')
    .update(`${deviceId}:${updateId}`)
    .digest();
  // Use first 4 bytes as an unsigned 32-bit integer
  const num = digest.readUInt32BE(0);
  return num % 100;
}

export function isDeviceInRollout(
  deviceId: string,
  updateId: string,
  percentage: number,
): boolean {
  if (percentage <= 0) return false;
  if (percentage >= 100) return true;
  return getRolloutBucket(deviceId, updateId) < percentage;
}
