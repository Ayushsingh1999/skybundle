import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SkyBundleCliConfig {
  serverUrl: string;
  channel: string;
  publicKeyPath: string;
  privateKeyPath: string;
  adminToken?: string;
}

export function loadCliConfig(cwd: string): SkyBundleCliConfig {
  const envPath = join(cwd, '.env');
  if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
  const configPath = join(cwd, 'skybundle.config.json');
  if (!existsSync(configPath)) {
    throw new Error('Missing skybundle.config.json. Run "skybundle init" first.');
  }
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<SkyBundleCliConfig>;
  return {
    serverUrl: (raw.serverUrl ?? 'http://localhost:8787').replace(/\/$/, ''),
    channel: raw.channel ?? 'production',
    publicKeyPath: raw.publicKeyPath ?? './skybundle.public.pem',
    privateKeyPath: raw.privateKeyPath ?? './skybundle.private.key',
    adminToken: process.env.SKYBUNDLE_ADMIN_TOKEN ?? raw.adminToken ?? 'dev-admin-token',
  };
}

const SHORT_FLAG_ALIASES: Record<string, string> = {
  p: 'platform',
  c: 'channel',
  t: 'app-version',
  f: 'mandatory',
  m: 'message',
  r: 'rollout',
};

export function parseFlags(args: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let key: string;
    if (arg.startsWith('--')) {
      key = arg.slice(2);
    } else if (arg.startsWith('-') && arg.length === 2) {
      key = SHORT_FLAG_ALIASES[arg.slice(1)] ?? arg.slice(1);
    } else {
      continue;
    }
    const next = args[i + 1];
    if (!next || next.startsWith('-')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}
