/**
 * Shared transport helpers for E2EE-encrypted user blobs.
 * Mirrors Desktop desktop/src/renderer/services/e2ee/e2eeBlobTransport.ts.
 */

import type { BlobV1Context } from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import type { E2EEService } from './e2eeService';

export type BlobDomain =
  | 'user_preferences'
  | 'saved_gifs'
  | 'friend_organization'
  | 'presence_override_preferences'
  | 'link_preview_policy';

export const BLOB_DOMAINS: Readonly<
  Record<BlobDomain, { readonly endpoint: string; readonly responseKey: string }>
> = {
  user_preferences: {
    endpoint: '/users/me/preferences',
    responseKey: 'preferences',
  },
  saved_gifs: {
    endpoint: '/users/me/saved-gifs',
    responseKey: 'saved_gifs',
  },
  friend_organization: {
    endpoint: '/users/me/friend-organization',
    responseKey: 'friend_organization',
  },
  presence_override_preferences: {
    endpoint: '/users/me/presence-overrides/custom_text',
    responseKey: 'preference',
  },
  link_preview_policy: {
    endpoint: '/users/me/link-preview-policy',
    responseKey: 'link_preview_policy',
  },
};

export type RotationFetchResult =
  | { kind: 'absent' }
  | { kind: 'present'; version: number; plaintext: unknown }
  | { kind: 'undecryptable'; version: number }
  | { kind: 'error' };

function isCurrentOp(signal?: AbortSignal, isCurrent?: () => boolean): boolean {
  return signal?.aborted !== true && (isCurrent === undefined || isCurrent());
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Fetches and decrypts an encrypted blob. A present row that fails decryption
 * returns `{ blob: null, pushBootstrap: false }` (fail-closed) so local state
 * never overwrites ciphertext encrypted under a different key. Only an explicit
 * `null` row sets `pushBootstrap: true`.
 */
export async function fetchEncryptedBlob<T>(
  api: ConcordApi,
  e2ee: E2EEService,
  domain: BlobDomain,
  options?: {
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    v1Context?: BlobV1Context;
  },
): Promise<{ blob: T | null; pushBootstrap: boolean }> {
  const { endpoint, responseKey } = BLOB_DOMAINS[domain];
  if (!e2ee.isInitialized || !e2ee.hasPreferencesKey || !isCurrentOp(options?.signal, options?.isCurrent)) {
    return { blob: null, pushBootstrap: false };
  }
  try {
    const res = await api.e2eeRawRequest('GET', endpoint, undefined, {
      signal: options?.signal,
    });
    if (!isCurrentOp(options?.signal, options?.isCurrent) || !res.ok) {
      return { blob: null, pushBootstrap: false };
    }
    const root = asObject(res.data);
    if (!root || !(responseKey in root)) return { blob: null, pushBootstrap: false };
    const wrapper = root[responseKey];
    if (wrapper === null) return { blob: null, pushBootstrap: true };
    const row = asObject(wrapper);
    const encryptedData = row?.encrypted_data;
    if (typeof encryptedData !== 'string' || encryptedData.length === 0) {
      return { blob: null, pushBootstrap: false };
    }
    const decrypted = await e2ee.decryptPreferences<T>(encryptedData, options?.v1Context);
    if (!isCurrentOp(options?.signal, options?.isCurrent)) {
      return { blob: null, pushBootstrap: false };
    }
    return { blob: decrypted, pushBootstrap: false };
  } catch {
    return { blob: null, pushBootstrap: false };
  }
}

/**
 * Authoritative fetch returning the CAS version for atomic password-change
 * blob rotation. Distinguishes `absent`, `present`, `undecryptable`, and `error`.
 */
export async function fetchBlobRowForRotation(
  api: ConcordApi,
  e2ee: E2EEService,
  domain: BlobDomain,
  signal?: AbortSignal,
  v1Context?: BlobV1Context,
): Promise<RotationFetchResult> {
  const { endpoint, responseKey } = BLOB_DOMAINS[domain];
  if (!e2ee.isInitialized || !e2ee.hasPreferencesKey || signal?.aborted === true) {
    return { kind: 'error' };
  }
  try {
    const res = await api.e2eeRawRequest('GET', endpoint, undefined, { signal });
    if (!res.ok || !isCurrentOp(signal)) return { kind: 'error' };
    const root = asObject(res.data);
    if (!root || !(responseKey in root)) return { kind: 'error' };
    const wrapper = root[responseKey];
    if (wrapper === null) return { kind: 'absent' };
    const row = asObject(wrapper);
    const encryptedData = row?.encrypted_data;
    const version = row?.version;
    if (
      typeof encryptedData !== 'string' ||
      encryptedData.length === 0 ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 1
    ) {
      return { kind: 'error' };
    }
    try {
      const plaintext = await e2ee.decryptPreferences<unknown>(encryptedData, v1Context);
      if (!isCurrentOp(signal)) return { kind: 'error' };
      return { kind: 'present', version, plaintext };
    } catch {
      return { kind: 'undecryptable', version };
    }
  } catch {
    return { kind: 'error' };
  }
}

/**
 * Encrypts and PUTs a user blob. Re-checks `isCurrent` after encryption so a
 * stopped prior-account push cannot cross account boundaries.
 */
export async function pushEncryptedBlob<T>(
  api: ConcordApi,
  e2ee: E2EEService,
  domain: BlobDomain,
  blob: T,
  options?: { signal?: AbortSignal; isCurrent?: () => boolean },
): Promise<void> {
  const { endpoint } = BLOB_DOMAINS[domain];
  if (!e2ee.isInitialized || !e2ee.hasPreferencesKey || !isCurrentOp(options?.signal, options?.isCurrent)) {
    return;
  }
  try {
    const encrypted = await e2ee.encryptPreferences(blob);
    if (!isCurrentOp(options?.signal, options?.isCurrent)) return;
    await api.e2eeRawRequest(
      'PUT',
      endpoint,
      { encrypted_data: encrypted },
      { signal: options?.signal },
    );
  } catch {
    // Non-fatal; next change will retry.
  }
}
