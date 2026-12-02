import type { Fact, FactKey } from './types';

/** Собрать ключ факта вида `"7x8"`. */
export function factKey(a: number, b: number): FactKey {
  return `${a}x${b}`;
}

/** Разобрать ключ факта. Бросает при неверном формате. */
export function parseFactKey(key: FactKey): { a: number; b: number } {
  const match = /^(\d+)x(\d+)$/.exec(key);
  if (!match) {
    throw new Error(`Invalid fact key: ${key}`);
  }
  return { a: Number(match[1]), b: Number(match[2]) };
}

/** Значение факта: произведение a * b. */
export function factValue(fact: Fact): number {
  return fact.a * fact.b;
}

const MIN_FACTOR = 2;
const MAX_FACTOR = 9;
const INITIAL_K = 0.2;

/** Создать 64 активных факта 2..9 x 2..9 с нулевой историей. */
export function createFacts(): Fact[] {
  const facts: Fact[] = [];
  for (let a = MIN_FACTOR; a <= MAX_FACTOR; a += 1) {
    for (let b = MIN_FACTOR; b <= MAX_FACTOR; b += 1) {
      facts.push({
        a,
        b,
        k: INITIAL_K,
        attempts: 0,
        corrections: 0,
        confidentCorrect: 0,
        hints: 0,
        medianTimeMs: 0,
        lastSeenAt: null,
        reviewStage: 0,
      });
    }
  }
  return facts;
}
