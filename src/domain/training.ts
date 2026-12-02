import type { Fact, FactKey } from './types';
import { factKey, parseFactKey } from './facts';
import { createRng, shuffle } from './rng';

export type TrainingOrder = 'asc' | 'mixed';

/** Уникальные факты выбранных таблиц. Пустой список таблиц — все факты. */
export function trainingPool(
  facts: readonly Fact[],
  tables: readonly number[],
): FactKey[] {
  const allowed = new Set(tables);
  const keys = facts
    .filter((fact) => allowed.size === 0 || allowed.has(fact.a) || allowed.has(fact.b))
    .map((fact) => factKey(fact.a, fact.b));
  return Array.from(new Set(keys));
}

function compareKeys(left: FactKey, right: FactKey): number {
  const a = parseFactKey(left);
  const b = parseFactKey(right);
  return a.a - b.a || a.b - b.b;
}

/**
 * Очередь тренировки нужной длины.
 * При нехватке уникальных фактов очередь повторяется циклами.
 */
export function makeTrainingQueue(
  facts: readonly Fact[],
  tables: readonly number[],
  length: number,
  order: TrainingOrder,
  seed: number,
): FactKey[] {
  const pool = trainingPool(facts, tables);
  const size = Math.max(0, Math.floor(length));
  if (pool.length === 0 || size === 0) return [];

  if (order === 'asc') {
    const sorted = pool.slice().sort(compareKeys);
    return Array.from({ length: size }, (_, index) => sorted[index % sorted.length] as FactKey);
  }

  const rng = createRng(seed);
  const queue: FactKey[] = [];
  while (queue.length < size) {
    const cycle = shuffle(pool, rng);
    for (const key of cycle) {
      if (queue.length >= size) break;
      queue.push(key);
    }
  }
  return queue;
}
