import { createFacts } from '../domain/facts';
import type { Coupon, Fact, Settings, Task } from '../domain/types';

/** Краткая карточка профиля (без тяжёлых данных). */
export interface ProfileMeta {
  id: string;
  labelId: string;
  avatarId: string;
  createdAt: number;
}

/** Результат забега: очки, высота, точность и запись для призрака. */
export interface RunRecord {
  points: number;
  height: number;
  accuracy: number;
  at: number;
  recording: Array<{ t: number; height: number }>;
}

/** Полный документ локального профиля. Один профиль — один документ. */
export interface ProfileDoc {
  schemaVersion: 1;
  profile: ProfileMeta;
  facts: Fact[];
  settings: Settings;
  tasks: Task[];
  coupons: Coupon[];
  bestRun: RunRecord | null;
  ghost: RunRecord | null;
  challenges: Record<string, { seed: number; points: number; height: number; accuracy: number; at: number }>;
  recentRuns: RunRecord[];
  /** Выбранный косметический скин (правила не меняет). */
  skinId: string;
}

/** Готовые метки: ввода текста нет, поэтому ПДн появиться не могут. */
export const PROFILE_LABELS = [
  'Зубр',
  'Лис',
  'Мишка',
  'Кот',
  'Сова',
  'Ёж',
  'Волк',
  'Заяц',
  'Панда',
  'Тигр',
  'Пингвин',
  'Лягушка',
] as const;

/** Готовые аватары (эмодзи, офлайн). */
export const PROFILE_AVATARS = [
  '🦬',
  '🦊',
  '🐻',
  '🐱',
  '🦉',
  '🦔',
  '🐺',
  '🐰',
  '🐼',
  '🐯',
  '🐧',
  '🐸',
] as const;

/** Максимум локальных профилей. */
export const MAX_PROFILES = 4;

/** Настройки по умолчанию для нового профиля. */
export const DEFAULT_SETTINGS: Settings = {
  locale: 'ru',
  sound: true,
  vibration: true,
  reducedMotion: false,
  phraseStyle: 'traditional',
  voiceId: '',
};

type StoreMode = 'idb' | 'local' | 'memory';

const DB_NAME = 'zubr';
const DB_VERSION = 1;
const PROFILES_STORE = 'profiles';
const META_STORE = 'meta';
const ACTIVE_KEY = 'activeProfileId';
const LS_PREFIX = 'zubr.profile.';
const LS_ACTIVE = 'zubr.active';
const SAVE_DEBOUNCE_MS = 300;

/** Документ в IndexedDB: keyPath `id` требует поле на верхнем уровне. */
type StoredDoc = ProfileDoc & { id: string };

const cache = new Map<string, ProfileDoc>();
const pending = new Map<string, ProfileDoc>();
const timers = new Map<string, number>();
const memoryMeta = new Map<string, unknown>();

let mode: StoreMode | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbBroken = false;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function hasLocalStorage(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const probe = 'zubr.probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function currentMode(): StoreMode {
  if (mode) return mode;
  if (hasIndexedDb()) mode = 'idb';
  else if (hasLocalStorage()) mode = 'local';
  else mode = 'memory';
  return mode;
}

function degrade(): void {
  idbBroken = true;
  mode = hasLocalStorage() ? 'local' : 'memory';
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase | null> {
  if (idbBroken) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    if (!hasIndexedDb()) {
      degrade();
      resolve(null);
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      degrade();
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROFILES_STORE)) {
        db.createObjectStore(PROFILES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      degrade();
      resolve(null);
    };
    request.onblocked = () => {
      degrade();
      resolve(null);
    };
  });

  return dbPromise;
}

/**
 * Открыть IndexedDB или деградировать в localStorage, если открыть не удалось.
 * Без этого `openDb() === null` оставлял режим `idb` и данные уходили в память.
 */
async function openIdbOrDegrade(): Promise<IDBDatabase | null> {
  const db = await openDb();
  if (!db && currentMode() === 'idb') degrade();
  return db;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function toStored(doc: ProfileDoc): StoredDoc {
  return { ...doc, id: doc.profile.id };
}

function fromStored(raw: unknown): ProfileDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as ProfileDoc & { id?: string };
  return normalizeDoc(value);
}

function normalizeDoc(raw: Partial<ProfileDoc> & { id?: string }): ProfileDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const profile = raw.profile;
  if (!profile || typeof profile.id !== 'string' || !profile.id) return null;

  const fallbackLabel = PROFILE_LABELS[0];
  const fallbackAvatar = PROFILE_AVATARS[0];
  const facts = Array.isArray(raw.facts) && raw.facts.length > 0 ? raw.facts : createFacts();

  return {
    schemaVersion: 1,
    profile: {
      id: profile.id,
      labelId: typeof profile.labelId === 'string' ? profile.labelId : fallbackLabel,
      avatarId: typeof profile.avatarId === 'string' ? profile.avatarId : fallbackAvatar,
      createdAt: typeof profile.createdAt === 'number' ? profile.createdAt : Date.now(),
    },
    facts,
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) },
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    coupons: Array.isArray(raw.coupons) ? raw.coupons : [],
    bestRun: raw.bestRun ?? null,
    ghost: raw.ghost ?? null,
    challenges: raw.challenges && typeof raw.challenges === 'object' ? raw.challenges : {},
    recentRuns: Array.isArray(raw.recentRuns) ? raw.recentRuns : [],
    skinId:
      raw.skinId === 'rocket' || raw.skinId === 'hero' ? raw.skinId : 'zubr',
  };
}

async function readStoredDocs(): Promise<ProfileDoc[]> {
  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(PROFILES_STORE, 'readonly');
        const rows = await requestResult(tx.objectStore(PROFILES_STORE).getAll());
        await transactionDone(tx);
        return rows
          .map((row) => fromStored(row))
          .filter((doc): doc is ProfileDoc => doc !== null);
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    const docs: ProfileDoc[] = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(LS_PREFIX)) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
          const doc = normalizeDoc(JSON.parse(raw) as Partial<ProfileDoc>);
          if (doc) docs.push(doc);
        } catch {
          // повреждённая запись пропускается, игра продолжается
        }
      }
      return docs;
    } catch {
      mode = 'memory';
    }
  }

  return [];
}

async function readStoredDoc(id: string): Promise<ProfileDoc | null> {
  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(PROFILES_STORE, 'readonly');
        const row = await requestResult(tx.objectStore(PROFILES_STORE).get(id));
        await transactionDone(tx);
        return fromStored(row);
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    try {
      const raw = localStorage.getItem(`${LS_PREFIX}${id}`);
      if (!raw) return null;
      return normalizeDoc(JSON.parse(raw) as Partial<ProfileDoc>);
    } catch {
      mode = 'memory';
    }
  }

  return null;
}

async function writeStoredDoc(doc: ProfileDoc): Promise<void> {
  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(PROFILES_STORE, 'readwrite');
        tx.objectStore(PROFILES_STORE).put(toStored(doc));
        await transactionDone(tx);
        return;
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    try {
      localStorage.setItem(`${LS_PREFIX}${doc.profile.id}`, JSON.stringify(doc));
      return;
    } catch {
      mode = 'memory';
    }
  }

  memoryMeta.set(`${LS_PREFIX}${doc.profile.id}`, doc);
}

async function readMetaValue<T>(key: string): Promise<T | null> {
  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(META_STORE, 'readonly');
        const row = await requestResult(
          tx.objectStore(META_STORE).get(key),
        ) as { key?: string; value?: T } | undefined;
        await transactionDone(tx);
        return row && 'value' in row ? (row.value ?? null) : null;
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    try {
      if (key === ACTIVE_KEY) return (localStorage.getItem(LS_ACTIVE) as T | null) ?? null;
      const raw = localStorage.getItem(`zubr.meta.${key}`);
      return raw === null ? null : (JSON.parse(raw) as T);
    } catch {
      mode = 'memory';
    }
  }

  const value = memoryMeta.get(key);
  return value === undefined ? null : (value as T);
}

async function writeMetaValue<T>(key: string, value: T): Promise<void> {
  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(META_STORE, 'readwrite');
        tx.objectStore(META_STORE).put({ key, value });
        await transactionDone(tx);
        return;
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    try {
      if (key === ACTIVE_KEY) {
        if (value === null) localStorage.removeItem(LS_ACTIVE);
        else localStorage.setItem(LS_ACTIVE, String(value));
        return;
      }
      localStorage.setItem(`zubr.meta.${key}`, JSON.stringify(value));
      return;
    } catch {
      mode = 'memory';
    }
  }

  if (value === null) memoryMeta.delete(key);
  else memoryMeta.set(key, value);
}

/** Список профилей, отсортированный по времени создания. */
export async function listProfiles(): Promise<ProfileMeta[]> {
  let stored: ProfileDoc[] = [];
  try {
    stored = await readStoredDocs();
  } catch {
    stored = [];
  }

  const byId = new Map<string, ProfileDoc>();
  for (const doc of stored) byId.set(doc.profile.id, doc);
  for (const [id, doc] of cache) byId.set(id, doc);

  return Array.from(byId.values())
    .map((doc) => doc.profile)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Загрузить профиль целиком. */
export async function loadProfile(id: string): Promise<ProfileDoc | null> {
  const cached = cache.get(id);
  if (cached) return cached;

  let doc: ProfileDoc | null = null;
  try {
    doc = await readStoredDoc(id);
  } catch {
    doc = null;
  }

  if (doc) cache.set(doc.profile.id, doc);
  return doc;
}

/** Сохранить профиль с дебаунсом 300 мс. Ошибки не пробрасываются. */
export function saveProfile(doc: ProfileDoc): void {
  const id = doc.profile.id;
  cache.set(id, doc);
  pending.set(id, doc);

  const existing = timers.get(id);
  if (existing !== undefined) clearTimeout(existing);

  const timer = setTimeout(() => {
    timers.delete(id);
    void flushOne(id);
  }, SAVE_DEBOUNCE_MS);
  timers.set(id, timer);
}

async function flushOne(id: string): Promise<void> {
  const doc = pending.get(id);
  if (!doc) return;
  pending.delete(id);
  try {
    await writeStoredDoc(doc);
  } catch {
    // прогресс остаётся в памяти; игру не роняем
  }
}

/** Немедленно записать все отложенные профили (например, на pagehide). */
export async function flushProfiles(): Promise<void> {
  const ids = Array.from(pending.keys());
  await Promise.allSettled(ids.map((id) => flushOne(id)));
}

/** ID активного профиля. */
export async function getActiveProfileId(): Promise<string | null> {
  try {
    const value = await readMetaValue<string>(ACTIVE_KEY);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Запомнить активный профиль. */
export async function setActiveProfileId(id: string): Promise<void> {
  try {
    await writeMetaValue(ACTIVE_KEY, id);
  } catch {
    // не критично для игры
  }
}

/** Удалить профиль и его документ. Активный профиль сбрасывается. */
export async function deleteProfile(id: string): Promise<void> {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  pending.delete(id);
  cache.delete(id);

  if (currentMode() === 'idb') {
    const db = await openIdbOrDegrade();
    if (db) {
      try {
        const tx = db.transaction(PROFILES_STORE, 'readwrite');
        tx.objectStore(PROFILES_STORE).delete(id);
        await transactionDone(tx);
      } catch {
        degrade();
      }
    }
  }

  if (currentMode() === 'local') {
    try {
      localStorage.removeItem(`${LS_PREFIX}${id}`);
    } catch {
      mode = 'memory';
    }
  }

  memoryMeta.delete(`${LS_PREFIX}${id}`);
  memoryMeta.delete(id);

  const active = await getActiveProfileId();
  if (active === id) {
    try {
      await writeMetaValue(ACTIVE_KEY, null);
    } catch {
      // не критично
    }
  }
}

/** Создать пустой документ профиля. */
export function createDefaultDoc(profile: ProfileMeta): ProfileDoc {
  return {
    schemaVersion: 1,
    profile: { ...profile },
    facts: createFacts(),
    settings: { ...DEFAULT_SETTINGS },
    tasks: [],
    coupons: [],
    bestRun: null,
    ghost: null,
    challenges: {},
    recentRuns: [],
    skinId: 'zubr',
  };
}

/** Заменить факт в документе по паре a×b, не мутируя исходный массив. */
export function replaceFact(doc: ProfileDoc, fact: Fact): ProfileDoc {
  let changed = false;
  const facts = doc.facts.map((current) => {
    if (current.a === fact.a && current.b === fact.b) {
      changed = true;
      return fact;
    }
    return current;
  });
  return changed ? { ...doc, facts } : doc;
}

/** Сгенерировать локальный id профиля без сервера. */
export function createProfileId(now = Date.now()): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `p_${crypto.randomUUID()}`;
    }
  } catch {
    // fallback ниже
  }
  return `p_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    void flushProfiles();
  });
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushProfiles();
  });
}
