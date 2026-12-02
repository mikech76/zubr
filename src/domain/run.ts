import type { Fact, FactKey, RunMode, RunState } from './types';
import { applyAnswer } from './mastery';
import { answerPoints } from './scoring';
import { makeQueue } from './selection';
import { hash32 } from './rng';

export interface RunAnswerResult {
  correct: boolean;
  source: 'first' | 'correction';
  points: number;
  heightDelta: number;
  cardClosed: boolean;
  showAnswer: boolean;
}

/** Высота по числу ошибок и первым попыткам (для тестов/аналитики). */
export function heightFor(errors: number, firstAttempts = 25): number {
  return Math.max(0, firstAttempts - 2 * errors);
}

/** Создать новый забег с детерминированной очередью на 25 фактов. */
export function createRun(
  mode: RunMode,
  seed: number,
  facts: readonly Fact[],
  now: number,
): { run: RunState; facts: Fact[]; queue: FactKey[] } {
  const queue = makeQueue(facts, seed, 25);
  const run: RunState = {
    id: `run_${hash32(`${mode}|${seed}|${now}`).toString(36)}`,
    mode,
    queue,
    current: queue[0] ?? null,
    firstAttempts: 0,
    errors: 0,
    height: 0,
    points: 0,
    streak: 0,
    maxStreak: 0,
    correctFirst: 0,
    correctionStage: 0,
    awaitingCorrection: false,
    status: 'active',
    startedAt: now,
    elapsedMs: 0,
  };

  return { run, facts: [...facts], queue };
}

/**
 * Обработать ответ. Возвращает новое состояние, обновлённый факт и результат.
 * Входное состояние не мутируется.
 */
export function submitAnswer(
  state: RunState,
  fact: Fact,
  value: number | null,
  elapsedMs: number,
  now: number,
): { state: RunState; fact: Fact; result: RunAnswerResult } {
  const correct = value === fact.a * fact.b;
  const source: 'first' | 'correction' = state.awaitingCorrection
    ? 'correction'
    : 'first';
  const totalElapsed = state.elapsedMs + Math.max(0, elapsedMs);
  const baseRaw = state.heightRaw ?? state.height;

  let next: RunState = { ...state, elapsedMs: totalElapsed };
  let points = 0;
  let rawHeight = baseRaw;
  let cardClosed = false;
  let showAnswer = false;

  if (source === 'first') {
    next = { ...next, firstAttempts: next.firstAttempts + 1 };

    if (correct) {
      // Слишком быстрый ответ не продлевает серию: очки считаются по текущей
      // серии (штраф за скорость), а не по увеличенной.
      const fast = elapsedMs < 600;
      const streakForPoints = fast ? state.streak : state.streak + 1;
      const nextStreak = fast ? state.streak : state.streak + 1;
      const gained = answerPoints(streakForPoints, elapsedMs);
      points = gained;
      rawHeight = baseRaw + 1;
      next = {
        ...next,
        points: state.points + gained,
        streak: nextStreak,
        maxStreak: Math.max(state.maxStreak, nextStreak),
        correctFirst: state.correctFirst + 1,
      };
      const rest = state.queue.slice(1);
      next = { ...next, queue: rest, current: rest[0] ?? null };
      cardClosed = true;
    } else {
      rawHeight = baseRaw - 2;
      next = {
        ...next,
        streak: 0,
        errors: state.errors + 1,
        correctionStage: 1,
        awaitingCorrection: true,
      };
      showAnswer = true;
    }
  } else if (correct) {
    rawHeight = baseRaw + 1;
    next = {
      ...next,
      streak: 0,
      correctionStage: 0,
      awaitingCorrection: false,
    };
    const rest = state.queue.slice(1);
    next = { ...next, queue: rest, current: rest[0] ?? null };
    cardClosed = true;
  } else {
    const stage = Math.min(3, state.correctionStage + 1) as 0 | 1 | 2 | 3;
    next = {
      ...next,
      correctionStage: stage,
      awaitingCorrection: true,
    };
    showAnswer = true;
  }

  // Высота не уходит ниже нуля на экране, но штраф переносится как долг:
  // иначе ранние ошибки «сгорают» и итог не равен max(0, 25 − 2e).
  const nextHeight = Math.max(0, rawHeight);
  const heightDelta = nextHeight - state.height;
  next = { ...next, height: nextHeight, heightRaw: rawHeight };

  // 25-я неверная первая попытка не закрывает забег: сначала нужно исправить
  // карточку. Иначе коррекция становится недоступной и высота теряет +1.
  const outOfFirstAttempts = next.firstAttempts >= 25 && !next.awaitingCorrection;
  if (outOfFirstAttempts || next.elapsedMs >= 300_000) {
    next = { ...next, status: 'finished' };
  }

  const updatedFact = applyAnswer(fact, {
    correct,
    source,
    elapsedMs,
    at: now,
  });

  return {
    state: next,
    fact: updatedFact,
    result: { correct, source, points, heightDelta, cardClosed, showAnswer },
  };
}
