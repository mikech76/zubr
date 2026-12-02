/**
 * RuStore adapter. RuStore builds ship as a Capacitor wrapper with fully local
 * assets, so this adapter performs no native calls and no network requests.
 * The cloud slot is backed by IndexedDB as a local key/value store; there is no
 * platform cloud and no leaderboard, hence `cloudSave: false` and
 * `leaderboard: false` in capabilities. Not wired to the UI yet.
 */

import type {
  PlatformAdapter,
  PlatformAuth,
  PlatformCapabilities,
  PlatformCloud,
  PlatformHaptics,
  PlatformLeaderboard,
} from './adapter';

const DB_NAME = 'zubr-rustore';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

export class RuStoreAdapter implements PlatformAdapter {
  readonly id = 'rustore';

  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  /** In-memory fallback when IndexedDB is missing (SSR, tests, privacy modes). */
  private readonly memory = new Map<string, string>();

  readonly capabilities: PlatformCapabilities = {
    platform: 'rustore',
    auth: false,
    cloudSave: false,
    leaderboard: false,
    haptics: typeof navigator !== 'undefined' && 'vibrate' in navigator,
    ads: false,
    payments: false,
  };

  async init(): Promise<void> {
    // Local-only platform: no SDK handshake, no network.
    await this.openDb();
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.db) {
      return Promise.resolve(this.db);
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        resolve(this.db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });

    return this.dbPromise;
  }

  private async readCloud(key: string): Promise<string | null> {
    const db = await this.openDb();
    if (!db) {
      return this.memory.get(key) ?? null;
    }
    return new Promise<string | null>((resolve) => {
      try {
        const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
        request.onsuccess = () => {
          const value: unknown = request.result;
          resolve(typeof value === 'string' ? value : null);
        };
        request.onerror = () => resolve(this.memory.get(key) ?? null);
      } catch {
        resolve(this.memory.get(key) ?? null);
      }
    });
  }

  private async writeCloud(key: string, value: string): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      this.memory.set(key, value);
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(value, key);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => {
          this.memory.set(key, value);
          resolve();
        };
        transaction.onabort = () => {
          this.memory.set(key, value);
          resolve();
        };
      } catch {
        this.memory.set(key, value);
        resolve();
      }
    });
  }

  private async removeCloud(key: string): Promise<void> {
    const db = await this.openDb();
    this.memory.delete(key);
    if (!db) {
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).delete(key);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  get cloud(): PlatformCloud {
    return {
      // Local IndexedDB store is available even though there is no platform cloud.
      available: true,
      read: (key) => this.readCloud(key),
      write: (key, value) => this.writeCloud(key, value),
      remove: (key) => this.removeCloud(key),
    };
  }

  readonly auth: PlatformAuth = {
    isAvailable: () => false,
    signIn: async () => null,
    getUser: () => null,
    signOut: async () => {},
  };

  readonly leaderboard: PlatformLeaderboard = {
    available: false,
    submit: async () => {},
    read: async () => [],
  };

  readonly haptics: PlatformHaptics = {
    impact: () => {},
    notification: () => {},
  };
}
