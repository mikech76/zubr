/** Косметические скины. Меняют только вид, но не правила и не числа. */

export type SkinId = 'zubr' | 'rocket' | 'hero';

export interface SkinConfig {
  id: SkinId;
  title: string;
  /** Эмодзи персонажа. */
  character: string;
  /** Акцентный цвет (звёзды, кнопки, прогресс). */
  accent: string;
  /** Фон сцены. */
  background: string;
}

export const SKINS: readonly SkinConfig[] = [
  {
    id: 'zubr',
    title: 'Зубрёжик',
    character: '🦬',
    accent: '#e8a33d',
    background:
      'linear-gradient(180deg, #f7e9d7 0%, #efdcc4 62%, #e6cdae 100%)',
  },
  {
    id: 'rocket',
    title: 'Ракета',
    character: '🚀',
    accent: '#5b8def',
    background:
      'linear-gradient(180deg, #eaf2ff 0%, #d1e2ff 60%, #b7cdf7 100%)',
  },
  {
    id: 'hero',
    title: 'Герой',
    character: '🦸',
    accent: '#e05a4f',
    background:
      'linear-gradient(180deg, #fff2e8 0%, #ffd9c9 60%, #f7c1ae 100%)',
  },
] as const;

export const DEFAULT_SKIN_ID: SkinId = 'zubr';

export function isSkinId(value: unknown): value is SkinId {
  return value === 'zubr' || value === 'rocket' || value === 'hero';
}

/** Скин по id с безопасным откатом на дефолт. */
export function getSkin(id: string | null | undefined): SkinConfig {
  return SKINS.find((skin) => skin.id === id) ?? (SKINS[0] as SkinConfig);
}
