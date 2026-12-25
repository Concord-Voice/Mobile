/**
 * Validated async StateStorage adapter for Zustand `persist` middleware.
 *
 * Zustand's built-in `createJSONStorage` performs no runtime validation on
 * deserialized JSON. This wrapper parses JSON and validates every hydrated
 * record through a Zod schema, returning `null` on corrupt or tampered data.
 * Never store passwords, tokens, or E2EE key material in this storage.
 */
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import type { z } from '../protocol/initZod';

export interface AsyncStateStorage {
  getItem(name: string): string | null | Promise<string | null>;
  setItem(name: string, value: string): void | Promise<void>;
  removeItem(name: string): void | Promise<void>;
}

export function createMemoryStorage(): AsyncStateStorage {
  const map = new Map<string, string>();
  return {
    getItem: name => map.get(name) ?? null,
    setItem: (name, value) => {
      map.set(name, value);
    },
    removeItem: name => {
      map.delete(name);
    },
  };
}

export function createValidatedStorage<T>(
  schema: z.ZodType<T>,
  backend: AsyncStateStorage = createMemoryStorage(),
): PersistStorage<T> {
  return {
    async getItem(name: string): Promise<StorageValue<T> | null> {
      try {
        const raw = await backend.getItem(name);
        if (raw === null) {
          return null;
        }
        const parsed: unknown = JSON.parse(raw);
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          Array.isArray(parsed) ||
          !('state' in parsed)
        ) {
          return null;
        }
        const record = parsed as { state: unknown; version?: unknown };
        const checked = schema.safeParse(record.state);
        if (!checked.success) {
          return null;
        }
        const version =
          typeof record.version === 'number' && Number.isInteger(record.version)
            ? record.version
            : undefined;
        return { state: checked.data, version };
      } catch {
        return null;
      }
    },
    async setItem(name: string, value: StorageValue<T>): Promise<void> {
      await backend.setItem(name, JSON.stringify(value));
    },
    async removeItem(name: string): Promise<void> {
      await backend.removeItem(name);
    },
  };
}
