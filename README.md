# SkyBundle

**Safe, self-hosted, zero-trust Over-The-Air (OTA) updates for React Native & Expo.**

SkyBundle lets you ship JavaScript, TypeScript, styles, and bundled static assets (`SKYARC1`) directly to iOS and Android users without waiting for App Store or Google Play review—while protecting production apps from the classic OTA failure modes.

---

## Why SkyBundle?

1. **Store-Upgrade Stale Bundle Guard:** Compares a compiled `nativeFingerprint` and `appVersion` in native code *before* JavaScript boots. If the user upgraded from the App Store / Play Store, incompatible cached OTA bundles are purged automatically.
2. **Two-Phase Health Window & Crash-Loop Watchdog:** Uses atomic A/B slots (`slot_a`, `slot_b`) and waits for a configurable stability window (default `10s`) before confirming an update. Two consecutive early crashes automatically blacklist the bad update and revert to the last working slot.
3. **Zero-Trust Ed25519 Signing:** Every update manifest is signed with your private key in CI and cryptographically verified natively on-device (`CryptoKit` on iOS, `Ed25519` on Android) before any bundle is downloaded or staged.
4. **Native-Change CI Guardrail:** `skybundle publish` checks your native dependency fingerprint (`Podfile.lock`, `build.gradle*`, and `react-native config`) and blocks publishing if native dependencies changed without a store release.
5. **Bundle + Static Assets (`SKYARC1`) & Binary Diffing (`SKYPATCH1`):** Packages JS + generated assets (`drawable-*`, `assets/`) with zero external C/zip dependencies, supports `SKYPATCH1` binary diffs with automatic full-bundle fallback, and resumes downloads via HTTP `Range`.
6. **Telemetry-Driven Auto-Halt:** Tracks `applied` and `rolled_back` check-ins and automatically halts a rollout (`0%`) if rollback rates spike.

---

## Packages

| Package | Description |
| :--- | :--- |
| `@skybundle/react-native` | React Native SDK (`SkyBundle.wrap`), Swift/Kotlin BootLoader, and Expo Config Plugin |
| `skybundle` | CLI (`init`, `keygen`, `fingerprint`, `publish`, `rollback`, `sim`, `doctor`) |
| `@skybundle/core` | Manifest schema, canonical JSON, Ed25519 sign/verify, semver, `SKYPATCH1`, `SKYARC1` |
| `@skybundle/fingerprint` | Deterministic iOS & Android native dependency fingerprint generator |
| `@skybundle/server-core` | Web-standard OTA router (`/check`, `/publish`, `/rollback`, `/telemetry`), `toNodeHandler`, Auto-Halt |
| `@skybundle/server-docker` | Single-container self-hosted server + Web Console UI |
| `@skybundle/adapter-cloudflare` | Edge adapter for Cloudflare Workers + R2 + D1 |
| `@skybundle/adapter-aws` | AWS S3 storage adapter with direct S3/CloudFront URL support |
| `@skybundle/adapter-mongodb` | MongoDB / Mongoose `MetadataAdapter` for Node/Express backends |

---

## Part 1: Choose & Set Up Your Backend

Pick **one** of the 4 backend options below:

### Option A: Express.js + MongoDB + AWS S3 (Production Node Server)

1. Install packages in your backend:
   ```bash
   npm install @skybundle/server-core @skybundle/adapter-aws @skybundle/adapter-mongodb @aws-sdk/client-s3 express mongoose dotenv
   ```
2. Create `services/skyBundleService.js`:
   ```js
   import { S3 } from "@aws-sdk/client-s3";
   import { createS3StorageAdapter, createAwsHandler } from "@skybundle/adapter-aws";
   import { createMongoMetadataAdapter } from "@skybundle/adapter-mongodb";

   export function createSkyBundleServer(mongoClient) {
     const db = mongoClient.db();

     const storage = createS3StorageAdapter({
       client: new S3({
         region: process.env.AWS_S3_REGION || "ap-south-1",
         credentials: {
           accessKeyId: process.env.AWS_S3_ACCESS_KEY_ID || "",
           secretAccessKey: process.env.AWS_S3_SECRET_ACCESS_KEY || "",
         },
       }),
       bucket: process.env.SKYBUNDLE_S3_BUCKET,
       prefix: "skybundle",
       // Optional: set publicBaseUrl (e.g. CloudFront CDN) so mobile devices
       // redirect directly to S3/CDN instead of proxying downloads through Express:
       // publicBaseUrl: process.env.SKYBUNDLE_CDN_URL,
     });

     const metadata = createMongoMetadataAdapter({
       manifests: db.collection("skybundle_manifests"),
       telemetry: db.collection("skybundle_telemetry"),
     });

     return createAwsHandler({
       storage,
       metadata,
       adminToken: process.env.SKYBUNDLE_ADMIN_TOKEN,
     });
   }
   ```
3. Mount in `index.js` (**mount before `express.json()`** so `toNodeHandler` receives raw JSON and binary upload streams):
   ```js
   import express from "express";
   import mongoose from "mongoose";
   import { toNodeHandler } from "@skybundle/server-core";
   import { createSkyBundleServer } from "./services/skyBundleService.js";

   const app = express();

   await mongoose.connect(process.env.MONGODB_URI);
   const skyBundleHandler = createSkyBundleServer(mongoose.connection.getClient());

   app.use("/skybundle", toNodeHandler(skyBundleHandler));
   app.use(express.json({ limit: "100mb" }));

   app.listen(process.env.PORT || 4000);
   ```
4. Backend `.env`:
   ```env
   PORT=4000
   MONGODB_URI=mongodb+srv://...
   SKYBUNDLE_S3_BUCKET=your-ota-bucket
   AWS_S3_REGION=ap-south-1
   AWS_S3_ACCESS_KEY_ID=AKIA...
   AWS_S3_SECRET_ACCESS_KEY=...
   SKYBUNDLE_ADMIN_TOKEN=your-random-secret-token
   ```

---

### Option B: Single-Container Self-Hosted (Docker / VPS)

```bash
SKYBUNDLE_ADMIN_TOKEN="your-secret-token" npx @skybundle/server-docker
```
* Runs on `http://localhost:8787` with file-backed persistence (`DATA_DIR=./skybundle-data`) and a Web Console at `GET /`.
* Or build with [packages/server-docker/Dockerfile](packages/server-docker/Dockerfile) and mount `/data`.

---

### Option C: Cloudflare Workers + R2 + D1 (Serverless Edge)

1. Apply [packages/adapter-cloudflare/schema.sql](packages/adapter-cloudflare/schema.sql) to your D1 database.
2. Export `createCloudflareWorker()` from `@skybundle/adapter-cloudflare` in your Worker entry file (`BUNDLES` = R2 bucket binding, `DB` = D1 binding, `SKYBUNDLE_ADMIN_TOKEN` = secret).

---

### Option D: Local Simulator (Zero-Setup Testing)

```bash
npx skybundle sim --port 8787
```
Logs every `/check`, `/bundles/*`, and `/telemetry` request in real time in memory.

---

## Part 2: Set Up Your Mobile App

### Step 1: Install & Generate Signing Keys

In your React Native or Expo project root:
```bash
npm install @skybundle/react-native
npm install -D skybundle
npx skybundle init
npx skybundle keygen
```

This creates:
* `skybundle.config.json` — set `serverUrl` (e.g. `https://api.yourapp.com/skybundle` or `http://localhost:4000/skybundle`) and `channel` (`production` or `staging`).
* `skybundle.public.pem` — Public key to embed in your mobile app.
* `skybundle.private.key` — **Keep secret** (CI only; add `skybundle.private.key` to `.gitignore`).

Compute your native binary fingerprint:
```bash
npx skybundle fingerprint android
npx skybundle fingerprint ios
```
Copy the `sha256:...` value for each platform.

---

### Step 2: Native Configuration (Choose Expo or Bare React Native)

#### Integration 1: Expo (Prebuild / CNG)
Add `@skybundle/react-native` to `plugins` in `app.json`, then run `npx expo prebuild`:
```json
{
  "expo": {
    "plugins": [
      [
        "@skybundle/react-native",
        {
          "nativeFingerprint": "sha256:<YOUR_FINGERPRINT>",
          "publicKey": "<BASE64_OR_PEM_OF_skybundle.public.pem>",
          "serverUrl": "https://api.yourapp.com/skybundle"
        }
      ]
    ]
  }
}
```

#### Integration 2: Bare React Native — Android

1. In `android/app/src/main/AndroidManifest.xml` (inside `<application>`):
   ```xml
   <meta-data
     android:name="SkyBundleNativeFingerprint"
     android:value="sha256:<YOUR_ANDROID_FINGERPRINT>" />
   <meta-data
     android:name="SkyBundlePublicKey"
     android:value="<BASE64_BODY_OF_skybundle.public.pem>" />
   ```
2. In `android/app/src/main/java/<your_package>/MainApplication.kt`:
   * **React Native 0.78+ (Bridgeless / `DefaultReactHost`):**
     ```kotlin
     import com.skybundle.SkyBundleBootLoader

     override val reactHost: ReactHost by lazy {
       getDefaultReactHost(
         context = applicationContext,
         packageList = PackageList(this).packages.apply {
           // ...
         },
         jsBundleFilePath = SkyBundleBootLoader.getJSBundleFile(applicationContext),
       )
     }
     ```
   * **Older React Native (`DefaultReactNativeHost`):**
     ```kotlin
     import com.skybundle.SkyBundleBootLoader

     override fun getJSBundleFile(): String? {
       return SkyBundleBootLoader.getJSBundleFile(applicationContext)
     }
     ```

#### Integration 3: Bare React Native — iOS

1. Run `cd ios && pod install && cd ..`.
2. Add `SkyBundleNativeFingerprint` (`String`: `sha256:<YOUR_IOS_FINGERPRINT>`) and `SkyBundlePublicKey` (`String`: contents of `skybundle.public.pem`) to `ios/<YourApp>/Info.plist`.
3. In `ios/<YourApp>/AppDelegate.swift`:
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

---

### Step 3: Wrap Your App Root (`App.tsx` or `app/_layout.tsx`)

```tsx
import { Platform } from 'react-native';
import { SkyBundle } from '@skybundle/react-native';

function RootApp() {
  return /* your app UI / providers */;
}

export default SkyBundle.wrap({
  serverUrl: 'https://api.yourapp.com/skybundle',
  channel: 'production',
  platform: Platform.OS as 'ios' | 'android',
  appVersion: '1.0.0',
  deviceId: 'unique-device-id',
  reloadOnForceUpdate: true,
  stabilityWindowMs: 10_000,
  onError: (err) => console.error('[SkyBundle] Error:', err),
  onUpdateProcessCompleted: (res) => console.log('[SkyBundle] Completed:', res),
})(RootApp);
```

*(For local testing on a **physical Android device** over USB, set `serverUrl: 'http://localhost:4000/skybundle'` and run `adb reverse tcp:4000 tcp:4000`. For an **Android Emulator**, use `http://10.0.2.2:4000/skybundle`.)*

---

## Part 3: Ship Store Build & Push OTA Updates

1. **Build and release your native binary (APK/AAB/IPA) once.**
2. **Push JS/TS/styles/assets OTA updates anytime:**
   Put `SKYBUNDLE_ADMIN_TOKEN` (and optionally `SKYBUNDLE_SERVER_URL`) in `.env`, `.env.local`, or `.env.<channel>` (e.g. `.env.staging`, `.env.production`), or pass `--env-file <path>`:
   ```bash
   # Auto-bundles JS + assets (SKYARC1), signs with Ed25519, and publishes
   npx skybundle publish \
     -p android \
     -t ">=1.0.0" \
     -c production \
     -f \
     -m "Fix checkout button spacing"
   ```
3. **Differential `SKYPATCH1` update (optional):**
   ```bash
   npx skybundle publish \
     -p android \
     -t ">=1.0.0" \
     -c production \
     --bundle ./dist/v2.bundle \
     --base-bundle ./dist/v1.bundle \
     --base-update-id upd_123456
   ```
4. **Instant rollback:**
   ```bash
   npx skybundle rollback --update-id upd_123456 --reason "Regression in checkout"
   ```

### CLI Reference

| Command | Description |
| :--- | :--- |
| `skybundle init` | Creates `skybundle.config.json` |
| `skybundle keygen` | Generates Ed25519 keypair (`skybundle.public.pem` / `skybundle.private.key`) |
| `skybundle fingerprint <ios\|android>` | Computes deterministic native fingerprint |
| `skybundle publish` | Flags: `-p` (`--platform`), `-t` (`--app-version`), `-c` (`--channel`), `-f` (`--mandatory`), `-m` (`--message`), `-r` (`--rollout`), `--env-file`, `--bundle`, `--fingerprint`, `--force` |
| `skybundle rollback` | Flags: `--update-id`, `--reason` |
| `skybundle sim` | Starts local OTA simulator (`--port 8787`) |
| `skybundle doctor` | Verifies config, keys, and server `/health` |

---

## What Can vs. Cannot Be Updated via OTA

* **Can be updated:** UI/layouts, Tailwind/NativeWind styles, JS/TS business logic, state management, API endpoints, routing, and bundled assets (`SKYARC1`).
* **Cannot be updated (requires a new store build):** Adding/upgrading native modules, `AndroidManifest.xml` / `Info.plist` permission changes, Swift/Kotlin/Obj-C code changes, or React Native / Expo SDK upgrades. *(SkyBundle's native fingerprint guardrail automatically blocks accidental publishes when native deps change.)*

## Troubleshooting

1. **Verify the server is serving an update manually:**
   ```bash
   curl "http://localhost:4000/skybundle/check?platform=android&channel=staging&appVersion=1.0.0&fingerprint=sha256:<YOUR_FP>&deviceId=test"
   ```
   * `200`: Returns the signed manifest.
   * `204`: No update matches `platform`, `channel`, `appVersionRange`, `nativeFingerprint`, or rollout %.
2. **Check live device logs on Android:**
   ```bash
   adb logcat -s ReactNativeJS
   ```
   Look for `[SkyBundle] Completed: { updated: true, updateId: "upd_..." }`.
   * If `updated: false` with an `updateId` present, verify `SkyBundlePublicKey` matches `skybundle.public.pem` and your metadata adapter does not mutate the signed manifest fields.
3. **Physical Android phone cannot reach `localhost:4000`:**
   Run `adb reverse tcp:4000 tcp:4000` and ensure `android:usesCleartextTraffic="true"` is enabled for local HTTP testing.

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
