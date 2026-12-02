/**
 * VK Mini Apps adapter. Optional by design: without `window.vkBridge` every
 * service is a no-op. With the bridge only VK Storage and basic auth are used;
 * VK Bridge has no direct submit/read leaderboard API, so the leaderboard stays
 * unavailable. Not wired to the UI yet.
 */

import type {
  PlatformAdapter,
  PlatformAuth,
  PlatformCapabilities,
  PlatformCloud,
  PlatformHaptics,
  PlatformLeaderboard,
  PlatformUser,
} from './adapter';

interface VkBridge {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

interface VkUserInfo {
  readonly id?: number | string;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly screen_name?: string;
}

interface VkStorageGetResponse {
  readonly keys?: readonly { readonly key?: string; readonly value?: string }[];
}

function getVkBridge(): VkBridge | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (window as Window & { vkBridge?: VkBridge }).vkBridge ?? null;
}

export class VkAdapter implements PlatformAdapter {
  readonly id = 'vk-mini-apps';

  private user: PlatformUser | null = null;

  private hasBridge(): boolean {
    return getVkBridge() !== null;
  }

  get capabilities(): PlatformCapabilities {
    const ready = this.hasBridge();
    return {
      platform: 'vk-mini-apps',
      auth: ready,
      cloudSave: ready,
      // No direct VK Bridge API for submit/read of a score table.
      leaderboard: false,
      haptics: false,
      ads: false,
      payments: false,
    };
  }

  async init(): Promise<void> {
    const bridge = getVkBridge();
    if (!bridge) {
      return;
    }
    try {
      await bridge.send('VKWebAppInit');
    } catch {
      // The bridge may reject outside the VK client: stay inert.
    }
  }

  private async signIn(): Promise<PlatformUser | null> {
    const bridge = getVkBridge();
    if (!bridge) {
      return null;
    }
    try {
      const info = (await bridge.send('VKWebAppGetUserInfo')) as VkUserInfo;
      const id = info.id === undefined ? '' : String(info.id);
      const name = [info.first_name, info.last_name].filter(Boolean).join(' ').trim();
      this.user = { id, name: name || (info.screen_name ?? '') };
      return this.user;
    } catch {
      return null;
    }
  }

  readonly auth: PlatformAuth = {
    isAvailable: () => this.hasBridge(),
    signIn: () => this.signIn(),
    getUser: () => this.user,
    signOut: async () => {
      this.user = null;
    },
  };

  private async readCloud(key: string): Promise<string | null> {
    const bridge = getVkBridge();
    if (!bridge) {
      return null;
    }
    try {
      const response = (await bridge.send('VKWebAppStorageGet', {
        keys: [key],
      })) as VkStorageGetResponse;
      return response.keys?.[0]?.value ?? null;
    } catch {
      return null;
    }
  }

  private async writeCloud(key: string, value: string): Promise<void> {
    const bridge = getVkBridge();
    if (!bridge) {
      return;
    }
    try {
      await bridge.send('VKWebAppStorageSet', { key, value });
    } catch {
      // Storage is best effort.
    }
  }

  private async removeCloud(key: string): Promise<void> {
    const bridge = getVkBridge();
    if (!bridge) {
      return;
    }
    try {
      // VK Storage has no delete call; an empty value erases the payload.
      await bridge.send('VKWebAppStorageSet', { key, value: '' });
    } catch {
      // Best effort.
    }
  }

  get cloud(): PlatformCloud {
    const adapter = this;
    return {
      get available() {
        return adapter.hasBridge();
      },
      read: (key) => this.readCloud(key),
      write: (key, value) => this.writeCloud(key, value),
      remove: (key) => this.removeCloud(key),
    };
  }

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
