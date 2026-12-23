import type { SkyBundleCliConfig } from './config.js';

export async function runRollback(
  config: SkyBundleCliConfig,
  updateId: string,
  reason = 'MANUAL_ROLLBACK',
): Promise<void> {
  const res = await fetch(`${config.serverUrl}/rollback`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.adminToken ?? ''}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ updateId, reason }),
  });
  if (!res.ok) {
    throw new Error(`Rollback failed: ${res.status} ${await res.text()}`);
  }
}
