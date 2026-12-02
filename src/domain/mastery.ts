import type { AttemptSource, Fact } from './types';

/** Входные данные попытки для пересчёта факта. */
export interface AnswerInput {
  correct: boolean;
  source: AttemptSource;
  elapsedMs: number;
  at: number;
}

const K_MIN = 0.02;
const K_MAX = 0.98;
const K_RATE = 0.2;
const MEDIAN_ALPHA = 0.3;

/** Множитель скорости ответа для роста K. */
export function timeFactor(ms: number): number {
  if (ms < 600) return 0.25;
  if (ms > 8000) return 0.5;
  return 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Пересчитать факт по попытке. Вход не мутируется.
 *
 * - `first`: обновляет K по времени, attempts, confidentCorrect, medianTimeMs;
 * - `correction`: только corrections;
 * - `hint`: только hints;
 * - `auto`: без изменений.
 */
export function applyAnswer(fact: Fact, answer: AnswerInput): Fact {
  const { correct, source, elapsedMs, at } = answer;

  if (source === 'first') {
    const target = correct ? 1 : 0;
    const nextK = clamp(
      fact.k + K_RATE * timeFactor(elapsedMs) * (target - fact.k),
      K_MIN,
      K_MAX,
    );
    const nextMedian =
      fact.medianTimeMs > 0
        ? fact.medianTimeMs * (1 - MEDIAN_ALPHA) + elapsedMs * MEDIAN_ALPHA
        : elapsedMs;

    return {
      ...fact,
      k: nextK,
      attempts: fact.attempts + 1,
      confidentCorrect: fact.confidentCorrect + (correct ? 1 : 0),
      medianTimeMs: nextMedian,
      lastSeenAt: at,
    };
  }

  if (source === 'correction') {
    return { ...fact, corrections: fact.corrections + 1 };
  }

  if (source === 'hint') {
    return { ...fact, hints: fact.hints + 1 };
  }

  return { ...fact };
}

/** Человекочитаемая метка освоенности по K. */
export function masteryLabel(k: number): string {
  if (k < 0.4) return 'не знает';
  if (k < 0.7) return 'учит';
  if (k < 0.85) return 'знает';
  return 'мастер';
}
