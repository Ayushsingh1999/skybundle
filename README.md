# SkyBundle

**Safe, self-hosted, zero-trust Over-The-Air (OTA) updates for React Native & Expo.**

SkyBundle lets you ship JavaScript, TypeScript, and asset updates directly to iOS and Android users without waiting for App Store or Google Play review—while protecting your app against the classic OTA failure modes.

---

## Why SkyBundle?

1. **Store-Upgrade Stale Bundle Guard:** Compares a compiled `nativeFingerprint` and `appVersion` in native code *before* JavaScript boots. If the user upgraded from the App Store / Play Store, incompatible cached OTA bundles are purged automatically.
2. **Two-Phase Health Window & Crash-Loop Watchdog:** Uses atomic A/B slots (`slot_a`, `slot_b`) and waits for a configurable stability window (default `10s`) before confirming an update. Two consecutive early crashes automatically blacklist the bad update and revert to the last working slot.
3. **Zero-Trust Ed25519 Signing:** Every update manifest is signed with your private key in CI and cryptographically verified natively on-device (`CryptoKit` on iOS, `Ed25519` on Android) before any bundle is downloaded or staged.
4. **Native-Change CI Guardrail:** `skybundle publish` checks your native dependency fingerprint (`Podfile.lock`, `build.gradle*`, and `react-native config`) and blocks publishing if native dependencies changed without a store release.
5. **Zero-C-Dep Binary Diffing (`SKYPATCH1`) & `Range` Resume:** Generates compact raw-deflated binary diffs with automatic full-bundle fallback and HTTP `Range` resume support—without linking `libbz2` or C++ patch libraries.
6. **Telemetry-Driven Auto-Halt:** The control plane tracks `applied` and `rolled_back` check-ins and automatically halts a rollout (`0%`) if rollback rates spike.

---

## Packages

| Package | Description |
| :--- | :--- |
| `@skybundle/react-native` | React Native SDK, Swift/Kotlin BootLoader, and Expo Config Plugin |
| `skybundle` | CLI (`init`, `keygen`, `fingerprint`, `publish`, `rollback`, `sim`, `doctor`) |
| `@skybundle/core` | Manifest schema, canonical JSON, Ed25519 sign/verify, semver, `SKYPATCH1` |
| `@skybundle/fingerprint` | Deterministic iOS & Android native dependency fingerprint generator |
| `@skybundle/server-core` | Web-standard OTA router (`/check`, `/publish`, `/rollback`, `/telemetry`), `toNodeHandler`, Auto-Halt |
| `@skybundle/server-docker` | Single-container self-hosted server + Web Console UI |
| `@skybundle/adapter-cloudflare` | Edge adapter for Cloudflare Workers + R2 + D1 |
| `@skybundle/adapter-aws` | AWS S3 storage adapter with direct S3/CDN URL support |
| `@skybundle/adapter-mongodb` | MongoDB / Mongoose `MetadataAdapter` for Express backends |

---

## End-to-End Setup Guide

### 1. Start Your Server

#### Option A: Local Simulator (for Testing)
```bash
npx skybundle sim --port 8787
```

#### Option B: Self-Hosted Server (Docker / Node)
```bash
SKYBUNDLE_ADMIN_TOKEN="your-secret-token" npx @skybundle/server-docker
```
* Runs on `http://localhost:8787` (Web Console at `GET /`).
* Or build with [packages/server-docker/Dockerfile](packages/server-docker/Dockerfile) and mount `/data`.

#### Option C: Cloudflare Workers + R2 + D1
Use `@skybundle/adapter-cloudflare` and apply [packages/adapter-cloudflare/schema.sql](packages/adapter-cloudflare/schema.sql) to your D1 database.

#### Option D: Existing Express.js + MongoDB + AWS S3 Backend
```js
import express from "express";
import { S3Client } from "@aws-sdk/client-s3";
import { toNodeHandler } from "@skybundle/server-core";
import { createS3StorageAdapter, createAwsHandler } from "@skybundle/adapter-aws";
import { createMongoMetadataAdapter } from "@skybundle/adapter-mongodb";

const app = express();
const storage = createS3StorageAdapter({
  client: new S3Client({ region: "ap-south-1" }),
  bucket: process.env.SKYBUNDLE_S3_BUCKET,
  publicBaseUrl: process.env.SKYBUNDLE_CDN_URL, // optional direct S3/CloudFront URL
});
const metadata = createMongoMetadataAdapter({ manifests: ManifestModel, telemetry: TelemetryModel });

app.use("/ota", toNodeHandler(createAwsHandler({
  storage,
  metadata,
  adminToken: process.env.SKYBUNDLE_ADMIN_TOKEN,
})));
```

---

### 2. Install in Your React Native App

```bash
npm install @skybundle/react-native
npm install -D skybundle
```

Initialize configuration and generate your Ed25519 keypair:
```bash
npx skybundle init
npx skybundle keygen
```

This creates:
* `skybundle.config.json` — CLI configuration (`serverUrl`, `channel`, key paths)
* `skybundle.public.pem` — Public key to embed in your mobile app
* `skybundle.private.key` — **Keep secret** (CI only; never commit to git)

Compute your native binary fingerprint:
```bash
npx skybundle fingerprint ios
npx skybundle fingerprint android
```

---

### 3. Wire Native Boot Loader

#### Expo (Prebuild / CNG)
Add `@skybundle/react-native` to `app.json` and run `npx expo prebuild`:
```json
{
  "expo": {
    "plugins": [
      [
        "@skybundle/react-native",
        {
          "nativeFingerprint": "sha256:<YOUR_FINGERPRINT>",
          "publicKey": "<CONTENTS_OF_skybundle.public.pem>",
          "serverUrl": "https://ota.yourapp.com"
        }
      ]
    ]
  }
}
```

#### Bare React Native CLI

**iOS (`ios/Podfile`, `Info.plist`, `AppDelegate.swift`):**
1. Run `cd ios && pod install`.
2. Add `SkyBundleNativeFingerprint` (`sha256:...`) and `SkyBundlePublicKey` (contents of `skybundle.public.pem`) to `Info.plist`.
3. In `AppDelegate.swift`:
```swift
override func bundleURL() -> URL? {
  #if DEBUG
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
  #else
    let embedded = Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    return SkyBundleBootLoader.shared.resolveBundleURL(fallbackURL: embedded)
  #endif
}
```

**Android (`AndroidManifest.xml`, `MainApplication.kt`):**
1. Inside `<application>` in `android/app/src/main/AndroidManifest.xml`:
```xml
<meta-data android:name="SkyBundleNativeFingerprint" android:value="sha256:<YOUR_FINGERPRINT>" />
<meta-data android:name="SkyBundlePublicKey" android:value="<CONTENTS_OF_skybundle.public.pem>" />
```
2. In `MainApplication.kt` inside `reactNativeHost`:
```kotlin
override fun getJSBundleFile(): String? {
  return SkyBundleBootLoader.getJSBundleFile(applicationContext)
}
```

---

### 4. Wire the JS SDK (`App.tsx`)

```tsx
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { SkyBundle } from '@skybundle/react-native';

const config = {
  serverUrl: Platform.OS === 'android' ? 'http://10.0.2.2:8787' : 'http://localhost:8787',
  channel: 'production',
  platform: Platform.OS as 'ios' | 'android',
  appVersion: '1.0.0',
  deviceId: 'unique-device-id',
  stabilityWindowMs: 10_000,
};

export default function App() {
  useEffect(() => {
    const unsub = SkyBundle.addListener((event) => {
      console.log('[SkyBundle]', event);
    });

    // Marks the active OTA update healthy after 10s without crashing
    const cancelTimer = SkyBundle.startStabilityWindow(config);

    // Check, verify, download (patch-first with full fallback), and stage
    SkyBundle.checkForUpdate(config).then(async (res) => {
      if (res.available && res.manifest) {
        await SkyBundle.downloadAndApply(config, res.manifest);
      }
    });

    return () => {
      unsub();
      cancelTimer();
    };
  }, []);

  return null;
}
```

---

## CLI Reference

```bash
# Generate Ed25519 signing keypair
npx skybundle keygen

# Initialize skybundle.config.json
npx skybundle init

# Compute native fingerprint (ios | android)
npx skybundle fingerprint ios

# Publish an OTA update (auto-bundles JS, blocks if native deps changed)
npx skybundle publish \
  -p ios \
  -t ">=1.0.0 <2.0.0" \
  -c production \
  -f \
  -m "Fix checkout spacing" \
  --fingerprint "sha256:<YOUR_FINGERPRINT>"

# Publish a differential SKYPATCH1 update against a previous bundle
npx skybundle publish \
  -p ios \
  -t ">=1.0.0 <2.0.0" \
  --bundle ./dist/v2.jsbundle \
  --base-bundle ./dist/v1.jsbundle \
  --base-update-id upd_123456

# Immediately halt/rollback a release
npx skybundle rollback --update-id upd_123456 --reason "Regression in checkout"

# Run local OTA simulator server
npx skybundle sim --port 8787

# Verify config, keys, and server connectivity
npx skybundle doctor
```

---

## What Can vs. Cannot Be Updated via OTA

* **Can be updated:** UI/layouts, Tailwind/NativeWind styles, JS/TS business logic, state management, bundled static images/SVGs/Lottie, API endpoints, and routing.
* **Cannot be updated (requires a new store build):** Adding/upgrading native modules, `AndroidManifest.xml` / `Info.plist` permission changes, Swift/Kotlin/Obj-C code changes, or React Native / Expo SDK upgrades. *(SkyBundle's native fingerprint guardrail automatically blocks accidental publishes when native deps change.)*

## Troubleshooting

1. **Verify the server is serving an update manually:**
   ```bash
   curl "https://ota.yourapp.com/check?platform=android&channel=production&appVersion=1.0.0&fingerprint=sha256:<YOUR_FP>&deviceId=test"
   ```
   A `200` returns the signed manifest; `204` means no update matches your `appVersion` range, `channel`, or `nativeFingerprint`.
2. **Release doesn't apply immediately:** Pass `-f` (`--mandatory`) during `skybundle publish` and set `reloadOnForceUpdate: true` in `SkyBundle.wrap(...)`, or close and reopen the app once staged.

---

## Monorepo Development

```bash
pnpm install
pnpm -r build
pnpm -r typecheck
pnpm -r test
```

## License

[MIT](LICENSE)
