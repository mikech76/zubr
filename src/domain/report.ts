import type { Fact } from './types';

export interface WeakFact {
  a: number;
  b: number;
  k: number;
  medianTimeMs: number;
}

export interface FactTotals {
  answers: number;
  corrections: number;
  hints: number;
}

/** Средний K по всем фактам профиля. */
export function overallAverageK(facts: readonly Fact[]): number {
  if (facts.length === 0) return 0;
  return facts.reduce((sum, fact) => sum + fact.k, 0) / facts.length;
}

/** Суммарные счётчики ответов, корректировок и подсказок. */
export function factTotals(facts: readonly Fact[]): FactTotals {
  return facts.reduce<FactTotals>(
    (totals, fact) => ({
      answers: totals.answers + fact.attempts,
      corrections: totals.corrections + fact.corrections,
      hints: totals.hints + fact.hints,
    }),
    { answers: 0, corrections: 0, hints: 0 },
  );
}

/** Самые слабые факты: низкий K, затем медленный ответ. */
export function weakFacts(facts: readonly Fact[], limit = 5): WeakFact[] {
  return facts
    .slice()
    .sort(
      (a, b) =>
        a.k - b.k ||
        b.medianTimeMs - a.medianTimeMs ||
        a.a - b.a ||
        a.b - b.b,
    )
    .slice(0, Math.max(0, limit))
    .map((fact) => ({
      a: fact.a,
      b: fact.b,
      k: fact.k,
      medianTimeMs: fact.medianTimeMs,
    }));
}

/** Средняя точность последних забегов (0..1). */
export function recentAccuracy(
  runs: readonly { accuracy: number }[],
  limit = 10,
): number {
  const slice = runs.slice(0, Math.max(0, limit));
  if (slice.length === 0) return 0;
  return slice.reduce((sum, run) => sum + run.accuracy, 0) / slice.length;
}
