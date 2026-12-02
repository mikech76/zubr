import { afterEach, describe, expect, it, vi } from 'vitest';

/** Минимальная реализация Storage для node-окружения тестов. */
class MemoryStorage {
  private data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  clear(): void {
    this.data.clear();
  }
}

function failingOpenIndexedDb(): { open: () => never } {
  return {
    open: () => {
      throw new Error('IndexedDB is not allowed in this context');
    },
  };
}

function erroringOpenIndexedDb(): { open: () => IDBOpenDBRequest } {
  return {
    open: () => {
      const request = {} as IDBOpenDBRequest & { onerror?: () => void };
      setTimeout(() => request.onerror?.(), 0);
      return request;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('repository fallback on broken IndexedDB', () => {
  it('пишет и читает профиль через localStorage, если indexedDB.open бросает', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('indexedDB', failingOpenIndexedDb());
    vi.stubGlobal('localStorage', storage);
    vi.resetModules();

    const repo = await import('../src/storage/repository');
    const meta = {
      id: 'p_fallback_1',
      labelId: repo.PROFILE_LABELS[0],
      avatarId: repo.PROFILE_AVATARS[0],
      createdAt: 1,
    };
    const doc = repo.createDefaultDoc(meta);
    doc.bestRun = {
      points: 42,
      height: 7,
      accuracy: 0.6,
      at: 10,
      recording: [{ t: 1000, height: 7 }],
    };

    repo.saveProfile(doc);
    await repo.flushProfiles();

    // Данные обязаны лежать в localStorage, а не только в памяти.
    expect(storage.getItem(`zubr.profile.${meta.id}`)).not.toBeNull();

    await repo.setActiveProfileId(meta.id);
    expect(storage.getItem('zubr.active')).toBe(meta.id);

    // Новая копия модуля: кеш пуст, читаем с диска.
    vi.resetModules();
    const repoReloaded = await import('../src/storage/repository');

    const profiles = await repoReloaded.listProfiles();
    expect(profiles.some((item) => item.id === meta.id)).toBe(true);

    const loaded = await repoReloaded.loadProfile(meta.id);
    expect(loaded?.bestRun?.points).toBe(42);
    expect(await repoReloaded.getActiveProfileId()).toBe(meta.id);
  });

  it('деградирует в localStorage, если открытие IndexedDB завершилось onerror', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('indexedDB', erroringOpenIndexedDb());
    vi.stubGlobal('localStorage', storage);
    vi.resetModules();

    const repo = await import('../src/storage/repository');
    const meta = {
      id: 'p_fallback_2',
      labelId: repo.PROFILE_LABELS[1],
      avatarId: repo.PROFILE_AVATARS[1],
      createdAt: 2,
    };

    repo.saveProfile(repo.createDefaultDoc(meta));
    await repo.flushProfiles();

    expect(storage.getItem(`zubr.profile.${meta.id}`)).not.toBeNull();
    const profiles = await repo.listProfiles();
    expect(profiles.some((item) => item.id === meta.id)).toBe(true);
  });
});
