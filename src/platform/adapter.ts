/**
 * Contract for platform-specific services (web today, Yandex/VK/RuStore later).
 * Not wired to the UI yet: it only fixes the shape from `_specs/04_PLATFORMS.md`.
 * The web implementation is intentionally a no-op so game code can depend on
 * the interface without branching per platform.
 */

export type PlatformId = 'web' | 'yandex-games' | 'vk-mini-apps' | 'rustore' | 'unknown';

export interface PlatformCapabilities {
  readonly platform: PlatformId;
  readonly auth: boolean;
  readonly cloudSave: boolean;
  readonly leaderboard: boolean;
  readonly haptics: boolean;
  readonly ads: boolean;
  readonly payments: boolean;
}

export interface PlatformUser {
  readonly id: string;
  readonly name: string;
}

export interface PlatformAuth {
  isAvailable(): boolean;
  signIn(): Promise<PlatformUser | null>;
  getUser(): PlatformUser | null;
  signOut(): Promise<void>;
}

export interface PlatformCloud {
  readonly available: boolean;
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface LeaderboardEntry {
  readonly score: number;
  readonly rank?: number;
  readonly user?: PlatformUser;
}

export interface PlatformLeaderboard {
  readonly available: boolean;
  submit(score: number): Promise<void>;
  read(): Promise<readonly LeaderboardEntry[]>;
}

export interface PlatformHaptics {
  impact(style?: 'light' | 'medium' | 'heavy'): void;
  notification(type?: 'success' | 'warning' | 'error'): void;
}

export interface PlatformAdapter {
  readonly id: string;
  readonly capabilities: PlatformCapabilities;
  init(): Promise<void>;
  readonly auth: PlatformAuth;
  readonly cloud: PlatformCloud;
  readonly leaderboard: PlatformLeaderboard;
  readonly haptics: PlatformHaptics;
}

const noopUser: PlatformUser | null = null;

/** Browser/PWA adapter: every platform service is a safe no-op. */
export const webAdapter: PlatformAdapter = {
  id: 'web',
  capabilities: {
    platform: 'web',
    auth: false,
    cloudSave: false,
    leaderboard: false,
    haptics: typeof navigator !== 'undefined' && 'vibrate' in navigator,
    ads: false,
    payments: false,
  },
  init: async () => {},
  auth: {
    isAvailable: () => false,
    signIn: async () => noopUser,
    getUser: () => noopUser,
    signOut: async () => {},
  },
  cloud: {
    available: false,
    read: async () => null,
    write: async () => {},
    remove: async () => {},
  },
  leaderboard: {
    available: false,
    submit: async () => {},
    read: async () => [],
  },
  haptics: {
    impact: () => {},
    notification: () => {},
  },
};
