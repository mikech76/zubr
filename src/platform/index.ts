/**
 * Platform detection and adapter factory. Kept separate from the UI: nothing
 * imports this yet, it is groundwork for the Yandex/VK/RuStore builds.
 */

import type { PlatformAdapter, PlatformId } from './adapter';
import { webAdapter } from './adapter';
import { RuStoreAdapter } from './rustore';
import { VkAdapter } from './vk';
import { YandexAdapter } from './yandex';

interface CapacitorGlobal {
  isNativePlatform?(): boolean;
}

interface PlatformWindow extends Window {
  YaGames?: unknown;
  vkBridge?: unknown;
  Capacitor?: CapacitorGlobal;
}

/**
 * Resolve the host platform from globals. Order matters: a VK build also has
 * `window` but no `YaGames`; a Capacitor shell exposes `Capacitor`.
 */
export function detectPlatform(): PlatformId {
  if (typeof window === 'undefined') {
    return 'web';
  }
  const global = window as PlatformWindow;
  if (global.YaGames) {
    return 'yandex-games';
  }
  if (global.vkBridge) {
    return 'vk-mini-apps';
  }
  if (global.Capacitor) {
    const isNative =
      typeof global.Capacitor.isNativePlatform === 'function'
        ? global.Capacitor.isNativePlatform()
        : true;
    if (isNative) {
      return 'rustore';
    }
  }
  return 'web';
}

/** Build the adapter for the current host. Safe to call without any SDK. */
export function createPlatformAdapter(): PlatformAdapter {
  switch (detectPlatform()) {
    case 'yandex-games':
      return new YandexAdapter();
    case 'vk-mini-apps':
      return new VkAdapter();
    case 'rustore':
      return new RuStoreAdapter();
    case 'web':
    default:
      return webAdapter;
  }
}

export { webAdapter } from './adapter';
export { RuStoreAdapter } from './rustore';
export { VkAdapter } from './vk';
export { YandexAdapter } from './yandex';
export type {
  LeaderboardEntry,
  PlatformAdapter,
  PlatformAuth,
  PlatformCapabilities,
  PlatformCloud,
  PlatformHaptics,
  PlatformId,
  PlatformLeaderboard,
  PlatformUser,
} from './adapter';
