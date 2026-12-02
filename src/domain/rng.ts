/** Детерминированный 32-битный хеш строки (FNV-1a). */
export function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Генератор псевдослучайных чисел mulberry32. Возвращает числа в [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Перемешать копию массива (Fisher-Yates). Вход не мутируется. */
export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = result[i] as T;
    result[i] = result[j] as T;
    result[j] = tmp;
  }
  return result;
}

/** Взвешенный выбор одного элемента. */
export function weightedPick<T>(
  items: readonly T[],
  weightOf: (item: T) => number,
  rng: () => number,
): T | null {
  if (items.length === 0) return null;

  const weights = items.map((item) => Math.max(0, weightOf(item)));
  let total = 0;
  for (const w of weights) total += w;

  if (total <= 0) {
    return items[Math.floor(rng() * items.length)] ?? null;
  }

  let r = rng() * total;
  for (let i = 0; i < items.length; i += 1) {
    r -= weights[i] as number;
    if (r < 0) return items[i] as T;
  }
  return items[items.length - 1] ?? null;
}
