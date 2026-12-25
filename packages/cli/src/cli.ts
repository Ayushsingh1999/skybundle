#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateSigningKeyPair, type Platform } from '@skybundle/core';
import { computeNativeFingerprint } from '@skybundle/fingerprint';
import { loadCliConfig, parseFlags } from './config.js';
import { runPublish } from './publish.js';
import { runRollback } from './rollback.js';
import { startSimServer } from './sim.js';

const args = process.argv.slice(2);
const command = args[0];
const flags = parseFlags(args.slice(1));

function printHelp(): void {
  console.log(`
SkyBundle CLI v0.1.0

Usage:
  skybundle keygen
  skybundle init
  skybundle fingerprint <ios|android>
  skybundle publish -p <ios|android> -t <semver> [-c <channel>] [-m <message>] [-f] [-r <0-100>] [--env-file <path>] [--bundle <path>] [--fingerprint <hash>] [--base-bundle <path> --base-update-id <id>] [--force]
  skybundle rollback --update-id <id> [--reason <text>]
  skybundle sim [--port 8787]
  skybundle doctor
`);
}

function runKeygen(): void {
  const cwd = process.cwd();
  const { publicKeyPem, privateKeyPem } = generateSigningKeyPair();
  writeFileSync(join(cwd, 'skybundle.public.pem'), publicKeyPem, 'utf8');
  writeFileSync(join(cwd, 'skybundle.private.key'), privateKeyPem, {
    encoding: 'utf8',
    mode: 0o600,
  });
  console.log('Generated Ed25519 keypair:');
  console.log('  - skybundle.public.pem  (embed in mobile app)');
  console.log('  - skybundle.private.key (keep secret in CI!)');
}

function runInit(): void {
  const config = {
    channel: 'production',
    publicKeyPath: './skybundle.public.pem',
    privateKeyPath: './skybundle.private.key',
    serverUrl: 'http://localhost:8787',
  };
  writeFileSync(
    join(process.cwd(), 'skybundle.config.json'),
    `${JSON.stringify(config, null, 2)}\n`,
    'utf8',
  );
  console.log('Created skybundle.config.json');
}

async function runDoctor(): Promise<void> {
  const cwd = process.cwd();
  const config = loadCliConfig(cwd);
  const pubOk = existsSync(resolve(cwd, config.publicKeyPath));
  const privOk = existsSync(resolve(cwd, config.privateKeyPath));
  console.log('SkyBundle Doctor:');
  console.log(`  Config:      OK (${config.serverUrl})`);
  console.log(`  Public key:  ${pubOk ? 'OK' : 'MISSING'}`);
  console.log(`  Private key: ${privOk ? 'OK' : 'MISSING'}`);
  try {
    const res = await fetch(`${config.serverUrl}/health`);
    console.log(`  Server:      ${res.ok ? 'OK' : `HTTP ${res.status}`}`);
  } catch (err) {
    console.log(`  Server:      UNREACHABLE (${(err as Error).message})`);
  }
}

async function main(): Promise<void> {
  switch (command) {
    case 'keygen':
      runKeygen();
      break;
    case 'init':
      runInit();
      break;
    case 'fingerprint': {
      const platform = args[1];
      if (platform !== 'ios' && platform !== 'android') {
        console.error('Error: specify platform "ios" or "android".');
        process.exit(1);
      }
      console.log(JSON.stringify(computeNativeFingerprint(process.cwd(), platform as Platform), null, 2));
      break;
    }
    case 'publish': {
      const platform = flags.platform;
      const bundle = flags.bundle;
      const appVersion = flags['app-version'];
      if ((platform !== 'ios' && platform !== 'android') || typeof appVersion !== 'string') {
        console.error('Error: --platform and --app-version are required.');
        process.exit(1);
      }
      const channel = typeof flags.channel === 'string' ? flags.channel : undefined;
      const envFile = typeof flags['env-file'] === 'string' ? flags['env-file'] : undefined;
      const config = loadCliConfig(process.cwd(), channel, envFile);
      const result = await runPublish({
        cwd: process.cwd(),
        config,
        platform,
        bundlePath: typeof bundle === 'string' ? bundle : undefined,
        entryFile: typeof flags['entry-file'] === 'string' ? flags['entry-file'] : undefined,
        appVersionRange: appVersion,
        channel: typeof flags.channel === 'string' ? flags.channel : undefined,
        rolloutPercentage: typeof flags.rollout === 'string' ? Number(flags.rollout) : 100,
        mandatory: Boolean(flags.mandatory),
        message: typeof flags.message === 'string' ? flags.message : undefined,
        expectedFingerprint: typeof flags.fingerprint === 'string' ? flags.fingerprint : undefined,
        force: Boolean(flags.force),
        baseBundlePath: typeof flags['base-bundle'] === 'string' ? flags['base-bundle'] : undefined,
        baseUpdateId: typeof flags['base-update-id'] === 'string' ? flags['base-update-id'] : undefined,
      });
      console.log(`Published ${result.updateId} (fingerprint: ${result.nativeFingerprint}, patches: ${result.patchCount})`);
      break;
    }
    case 'sim': {
      const port = typeof flags.port === 'string' ? Number(flags.port) : 8787;
      startSimServer(port);
      break;
    }
    case 'rollback': {
      const updateId = flags['update-id'];
      if (typeof updateId !== 'string') {
        console.error('Error: --update-id is required.');
        process.exit(1);
      }
      const channel = typeof flags.channel === 'string' ? flags.channel : undefined;
      const envFile = typeof flags['env-file'] === 'string' ? flags['env-file'] : undefined;
      const config = loadCliConfig(process.cwd(), channel, envFile);
      await runRollback(
        config,
        updateId,
        typeof flags.reason === 'string' ? flags.reason : undefined,
      );
      console.log(`Rolled back ${updateId}`);
      break;
    }
    case 'doctor':
      await runDoctor();
      break;
    default:
      printHelp();
      break;
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
