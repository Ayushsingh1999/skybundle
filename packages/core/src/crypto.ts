import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { canonicalize, type SignedManifest, type UpdateManifest } from './manifest.js';

export interface KeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

/**
 * Generates an Ed25519 keypair in PEM format for signing OTA manifests.
 */
export function generateSigningKeyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

/**
 * Signs an UpdateManifest using an Ed25519 private key.
 */
export function signManifest(
  manifest: UpdateManifest,
  privateKeyPem: string,
): SignedManifest {
  const payload = Buffer.from(canonicalize(manifest), 'utf8');
  const key = createPrivateKey(privateKeyPem);
  const sig = sign(null, payload, key).toString('base64');
  return {
    ...manifest,
    signature: `ed25519:${sig}`,
  };
}

/**
 * Verifies a SignedManifest against an Ed25519 public key.
 */
export function verifyManifest(
  signedManifest: SignedManifest,
  publicKeyPem: string,
): boolean {
  const { signature, ...manifest } = signedManifest;
  if (!signature.startsWith('ed25519:')) {
    return false;
  }
  const sigBytes = Buffer.from(signature.slice('ed25519:'.length), 'base64');
  const payload = Buffer.from(canonicalize(manifest), 'utf8');
  const key = createPublicKey(publicKeyPem);
  return verify(null, payload, key, sigBytes);
}

/**
 * Computes SHA-256 hex digest of a buffer or string.
 */
export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}
