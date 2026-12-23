# SkyBundle

Safe, self-hosted, zero-trust Over-The-Air (OTA) updates for React Native.

## Key Features
- **Native-First Safety:** Automatic native build fingerprint validation prevents post-store-update crashes.
- **Two-Phase Health & Crash-Loop Watchdog:** Atomic A/B slot swapping with automatic rollback if an update crashes during startup or within the stability window.
- **Zero-Trust Ed25519 Signing:** Every update manifest and bundle hash is cryptographically verified on-device before extraction.
- **Incremental Diffing:** Binary/Hermes bytecode diffing (`bsdiff`) with automatic fallback to full bundle downloads.
- **Self-Hosted & Pluggable:** Run on your own infrastructure (Docker, Cloudflare Workers + R2, AWS S3).

## Monorepo Structure
- `packages/core` (`@skybundle/core`) — Manifest schema, Ed25519 signing/verification, semver & rollout bucketing
- `packages/fingerprint` (`@skybundle/fingerprint`) — Native iOS & Android dependency fingerprint generator
- `packages/cli` (`skybundle`) — CLI (`init`, `keygen`, `publish`, `rollback`, `doctor`)
- `packages/react-native` (`@skybundle/react-native`) — React Native SDK, native loader, and Expo Config Plugin

## Development
```bash
pnpm install
pnpm -r build
pnpm -r test
```
