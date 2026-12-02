/**
 * Yandex Games adapter. Optional by design: when `window.YaGames` is missing
 * (plain web, VK, RuStore, tests) every call is a safe no-op and `init()` never
 * touches the network or throws. Not wired to the UI yet.
 */

import type {
  LeaderboardEntry,
  PlatformAdapter,
  PlatformAuth,
  PlatformCapabilities,
  PlatformCloud,
  PlatformHaptics,
  PlatformLeaderboard,
  PlatformUser,
} from './adapter';

const LEADERBOARD_NAME = 'zubr_best_run';

interface YaPlayer {
  getMode?(): string;
  getName?(): string;
  getUniqueID?(): string;
  getData?(keys?: string[]): Promise<Record<string, unknown>>;
  setData?(data: Record<string, unknown>, flush?: boolean): Promise<void>;
}

interface YaLeaderboardEntry {
  readonly score: number;
  readonly rank?: number;
  readonly player?: { readonly publicName?: string };
}

interface YaLeaderboards {
  setLeaderboardScore?(name: string, score: number): Promise<void>;
  getLeaderboardEntries?(
    name: string,
    params?: Record<string, unknown>,
  ): Promise<{ entries?: readonly YaLeaderboardEntry[] }>;
}

interface YaSdk {
  getPlayer?(options?: { scopes?: boolean }): Promise<YaPlayer>;
  getLeaderboards?(): Promise<YaLeaderboards>;
}

interface YaGamesGlobal {
  init?(config?: Record<string, unknown>): Promise<YaSdk>;
}

function getYaGames(): YaGamesGlobal | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (window as Window & { YaGames?: YaGamesGlobal }).YaGames ?? null;
}

export class YandexAdapter implements PlatformAdapter {
  readonly id = 'yandex-games';

  private sdk: YaSdk | null = null;
  private player: YaPlayer | null = null;
  private user: PlatformUser | null = null;

  /** True only when the Yandex SDK script exposed `YaGames` on the page. */
  private hasSdk(): boolean {
    return this.sdk !== null;
  }

  get capabilities(): PlatformCapabilities {
    const ready = this.hasSdk();
    return {
      platform: 'yandex-games',
      auth: ready,
      cloudSave: ready,
      leaderboard: ready,
      haptics: false,
      ads: false,
      payments: false,
    };
  }

  async init(): Promise<void> {
    const yaGames = getYaGames();
    if (!yaGames?.init) {
      // No SDK on the page: stay inert, do not make any network request.
      return;
    }
    try {
      this.sdk = await yaGames.init();
    } catch {
      this.sdk = null;
    }
  }

  private async getPlayer(scopes = false): Promise<YaPlayer | null> {
    if (this.player) {
      return this.player;
    }
    const sdk = this.sdk;
    if (!sdk?.getPlayer) {
      return null;
    }
    try {
      this.player = await sdk.getPlayer({ scopes });
      return this.player;
    } catch {
      return null;
    }
  }

  private async signIn(): Promise<PlatformUser | null> {
    const player = await this.getPlayer(true);
    if (!player) {
      return null;
    }
    const id = player.getUniqueID?.() ?? '';
    const name = player.getName?.() ?? '';
    this.user = { id, name };
    return this.user;
  }

  readonly auth: PlatformAuth = {
    isAvailable: () => this.hasSdk(),
    signIn: () => this.signIn(),
    getUser: () => this.user,
    signOut: async () => {
      this.user = null;
    },
  };

  private async readCloud(key: string): Promise<string | null> {
    const player = await this.getPlayer();
    if (!player?.getData) {
      return null;
    }
    try {
      const data = await player.getData([key]);
      const value = data[key];
      if (value === null || value === undefined) {
        return null;
      }
      return typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      return null;
    }
  }

  private async writeCloud(key: string, value: string): Promise<void> {
    const player = await this.getPlayer();
    if (!player?.setData) {
      return;
    }
    try {
      await player.setData({ [key]: value }, true);
    } catch {
      // Cloud save is best effort: a failed flush must not break the run.
    }
  }

  private async removeCloud(key: string): Promise<void> {
    const player = await this.getPlayer();
    if (!player?.setData) {
      return;
    }
    try {
      await player.setData({ [key]: null }, true);
    } catch {
      // Best effort, same as write.
    }
  }

  get cloud(): PlatformCloud {
    const adapter = this;
    return {
      get available() {
        return adapter.hasSdk();
      },
      read: (key) => this.readCloud(key),
      write: (key, value) => this.writeCloud(key, value),
      remove: (key) => this.removeCloud(key),
    };
  }

  get leaderboard(): PlatformLeaderboard {
    const available = this.hasSdk();
    return {
      get available() {
        return available;
      },
      submit: async (score) => {
        const sdk = this.sdk;
        if (!sdk?.getLeaderboards) {
          return;
        }
        try {
          const board = await sdk.getLeaderboards();
          await board.setLeaderboardScore?.(LEADERBOARD_NAME, score);
        } catch {
          // Leaderboard is optional, never fail the game because of it.
        }
      },
      read: async (): Promise<readonly LeaderboardEntry[]> => {
        const sdk = this.sdk;
        if (!sdk?.getLeaderboards) {
          return [];
        }
        try {
          const board = await sdk.getLeaderboards();
          const response = await board.getLeaderboardEntries?.(LEADERBOARD_NAME);
          const entries = response?.entries ?? [];
          return entries.map((entry) => ({
            score: entry.score,
            rank: entry.rank,
            user:
              entry.player?.publicName === undefined
                ? undefined
                : { id: entry.player.publicName, name: entry.player.publicName },
          }));
        } catch {
          return [];
        }
      },
    };
  }

  readonly haptics: PlatformHaptics = {
    impact: () => {},
    notification: () => {},
  };
}
