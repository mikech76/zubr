import type { Fact, FactKey } from './types';
import { factKey } from './facts';
import { createRng, shuffle, weightedPick } from './rng';

export interface SelectOptions {
  avoid?: FactKey[];
}

/** Вес факта для выбора: реже виденные и менее освоенные — чаще. */
function factWeight(fact: Fact): number {
  return 1 + 2 * (1 - fact.k) + (fact.lastSeenAt !== null ? 0.5 : 0);
}

/**
 * Выбрать следующий факт.
 * Исключает последние 3 из `recent` и все `opts.avoid`.
 * Если пул пуст — fallback на любой факт.
 */
export function selectNext(
  facts: readonly Fact[],
  recent: readonly FactKey[],
  rng: () => number,
  opts: SelectOptions = {},
): Fact | null {
  if (facts.length === 0) return null;

  const recentSet = new Set(recent.slice(-3));
  const avoidSet = new Set(opts.avoid ?? []);

  const eligible = facts.filter((fact) => {
    const key = factKey(fact.a, fact.b);
    return !recentSet.has(key) && !avoidSet.has(key);
  });

  if (eligible.length === 0) {
    return weightedPick(facts, factWeight, rng) ?? facts[0] ?? null;
  }

  return weightedPick(eligible, factWeight, rng);
}

/** Детерминированная очередь уникальных фактов длины `count`. */
export function makeQueue(
  facts: readonly Fact[],
  seed: number,
  count: number,
): FactKey[] {
  const rng = createRng(seed);
  const keys = facts.map((fact) => factKey(fact.a, fact.b));
  const unique = Array.from(new Set(keys));
  const shuffled = shuffle(unique, rng);
  return shuffled.slice(0, Math.max(0, count));
}
