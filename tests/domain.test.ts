import { describe, expect, it } from 'vitest';
import { createFacts, factKey, factValue, parseFactKey } from '../src/domain/facts';
import { applyAnswer } from '../src/domain/mastery';
import { heightFor, submitAnswer } from '../src/domain/run';
import {
  accuracy,
  accuracyBonus,
  answerPoints,
  comboMult,
  speedFactor,
} from '../src/domain/scoring';
import { createRng } from '../src/domain/rng';
import { makeQueue, selectNext } from '../src/domain/selection';
import { challengeSeed, makeDailyQueue, utcDate } from '../src/domain/challenge';
import {
  completeTask,
  confirmCoupon,
  createTask,
  issueCoupon,
  redeemCoupon,
  updateTask,
} from '../src/domain/tasks';
import type { RunState } from '../src/domain/types';

describe('facts', () => {
  it('createFacts даёт 64 факта с K = 0.2', () => {
    const facts = createFacts();
    expect(facts).toHaveLength(64);
    expect(facts.every((fact) => fact.k === 0.2)).toBe(true);
    expect(facts.every((fact) => fact.attempts === 0)).toBe(true);
    expect(facts.every((fact) => fact.lastSeenAt === null)).toBe(true);
    expect(new Set(facts.map((fact) => factKey(fact.a, fact.b))).size).toBe(64);

    const f78 = facts.find((fact) => fact.a === 7 && fact.b === 8);
    expect(f78).toBeDefined();
    expect(factValue(f78!)).toBe(56);
    expect(parseFactKey('7x8')).toEqual({ a: 7, b: 8 });
    expect(() => parseFactKey('bad')).toThrow();
  });
});

describe('mastery', () => {
  const makeStart = () => {
    const base = createFacts().find((fact) => fact.a === 7 && fact.b === 8)!;
    return { ...base, k: 0.2, attempts: 0, medianTimeMs: 0, lastSeenAt: null };
  };

  it('верный first-ответ 1000 мс поднимает K до 0.36', () => {
    const start = makeStart();
    const next = applyAnswer(start, {
      correct: true,
      source: 'first',
      elapsedMs: 1000,
      at: 123,
    });
    expect(next.k).toBeCloseTo(0.36, 5);
    expect(next.attempts).toBe(1);
    expect(next.confidentCorrect).toBe(1);
    expect(next.lastSeenAt).toBe(123);
    // вход не мутируется
    expect(start.k).toBe(0.2);
    expect(start.attempts).toBe(0);
  });

  it('ошибка опускает K до 0.16', () => {
    const next = applyAnswer(makeStart(), {
      correct: false,
      source: 'first',
      elapsedMs: 1000,
      at: 1,
    });
    expect(next.k).toBeCloseTo(0.16, 5);
    expect(next.confidentCorrect).toBe(0);
  });

  it('correction не меняет K', () => {
    const start = makeStart();
    const next = applyAnswer(start, {
      correct: true,
      source: 'correction',
      elapsedMs: 1000,
      at: 1,
    });
    expect(next.k).toBe(0.2);
    expect(next.corrections).toBe(1);
  });

  it('быстрый ответ (<600 мс) даёт меньший рост', () => {
    const fast = applyAnswer(makeStart(), {
      correct: true,
      source: 'first',
      elapsedMs: 500,
      at: 1,
    });
    const normal = applyAnswer(makeStart(), {
      correct: true,
      source: 'first',
      elapsedMs: 1000,
      at: 1,
    });
    expect(fast.k).toBeLessThan(normal.k);
    expect(fast.k).toBeCloseTo(0.24, 5);
  });
});

describe('height', () => {
  it('heightFor считает высоту по ошибкам', () => {
    expect(heightFor(6)).toBe(13);
    expect(heightFor(12)).toBe(1);
    expect(heightFor(25)).toBe(0);
  });
});

describe('scoring', () => {
  it('25 верных по 1200 мс: 546 + 200 = 746', () => {
    let sum = 0;
    for (let streak = 1; streak <= 25; streak += 1) {
      sum += answerPoints(streak, 1200);
    }
    expect(sum).toBe(546);
    expect(accuracyBonus(25, 1)).toBe(200);
    expect(sum + accuracyBonus(25, accuracy(25, 25))).toBe(746);
  });

  it('combo и speed на границах', () => {
    expect(comboMult(0)).toBe(1);
    expect(comboMult(5)).toBeCloseTo(1.5, 5);
    expect(comboMult(10)).toBe(2);
    expect(comboMult(25)).toBe(2);

    expect(speedFactor(0)).toBe(0.25);
    expect(speedFactor(599)).toBe(0.25);
    expect(speedFactor(600)).toBeCloseTo(1.35, 5);
    expect(speedFactor(2000)).toBe(1);
    expect(speedFactor(8000)).toBe(0.75);

    expect(answerPoints(1, 1200)).toBe(13);
    expect(accuracyBonus(14, 1)).toBe(0);
  });
});

describe('rng / queue', () => {
  it('одинаковый seed даёт одинаковую очередь без дублей', () => {
    const facts = createFacts();
    const a = makeQueue(facts, 42, 25);
    const b = makeQueue(facts, 42, 25);
    expect(a).toEqual(b);
    expect(a).toHaveLength(25);
    expect(new Set(a).size).toBe(25);

    const r1 = createRng(7);
    const r2 = createRng(7);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);
  });
});

describe('selection', () => {
  it('selectNext не выбирает последние 3 факта', () => {
    const facts = createFacts();
    const recent = [factKey(2, 2), factKey(3, 3), factKey(4, 4)];
    const rng = createRng(99);
    for (let i = 0; i < 50; i += 1) {
      const picked = selectNext(facts, recent, rng);
      expect(picked).not.toBeNull();
      expect(recent).not.toContain(factKey(picked!.a, picked!.b));
    }
  });
});

describe('run', () => {
  const facts = createFacts();
  const f78 = facts.find((fact) => fact.a === 7 && fact.b === 8)!;

  const base = (): RunState => ({
    id: 'test-run',
    mode: 'run',
    queue: [factKey(7, 8), factKey(9, 9)],
    current: factKey(7, 8),
    firstAttempts: 0,
    errors: 0,
    height: 10,
    points: 0,
    streak: 0,
    maxStreak: 0,
    correctFirst: 0,
    correctionStage: 0,
    awaitingCorrection: false,
    status: 'active',
    startedAt: 0,
    elapsedMs: 0,
  });

  it('верный first-ответ поднимает высоту и даёт очки', () => {
    const res = submitAnswer(base(), f78, 56, 1200, 100);
    expect(res.result.correct).toBe(true);
    expect(res.result.source).toBe('first');
    expect(res.state.height).toBe(11);
    expect(res.state.points).toBe(answerPoints(1, 1200));
    expect(res.state.streak).toBe(1);
    expect(res.result.cardClosed).toBe(true);
    expect(res.state.current).toBe(factKey(9, 9));
  });

  it('неверный first-ответ: высота -2, показ ответа, ожидание коррекции', () => {
    const res = submitAnswer(base(), f78, 1, 1200, 100);
    expect(res.result.correct).toBe(false);
    expect(res.state.height).toBe(8);
    expect(res.result.heightDelta).toBe(-2);
    expect(res.result.showAnswer).toBe(true);
    expect(res.state.awaitingCorrection).toBe(true);
    expect(res.state.correctionStage).toBe(1);
    expect(res.state.current).toBe(factKey(7, 8));
  });

  it('верная коррекция закрывает карточку и даёт +1 без очков', () => {
    const wrong = submitAnswer(base(), f78, 1, 1200, 100);
    const fixed = submitAnswer(wrong.state, wrong.fact, 56, 800, 200);
    expect(fixed.result.source).toBe('correction');
    expect(fixed.result.correct).toBe(true);
    expect(fixed.state.height).toBe(9);
    expect(fixed.result.points).toBe(0);
    expect(fixed.state.awaitingCorrection).toBe(false);
    expect(fixed.state.correctionStage).toBe(0);
    expect(fixed.result.cardClosed).toBe(true);
    expect(fixed.state.current).toBe(factKey(9, 9));
  });

  it('ранняя ошибка переносится долгом: итог max(0, 25 − 2e)', () => {
    const f99 = facts.find((fact) => fact.a === 9 && fact.b === 9)!;
    const start: RunState = { ...base(), height: 0, heightRaw: 0 };

    const wrong = submitAnswer(start, f78, 1, 1000, 100);
    expect(wrong.state.height).toBe(0);
    expect(wrong.state.heightRaw).toBe(-2);

    const fixed = submitAnswer(wrong.state, wrong.fact, 56, 800, 200);
    expect(fixed.state.height).toBe(0);
    expect(fixed.state.heightRaw).toBe(-1);
    expect(fixed.result.cardClosed).toBe(true);

    // 24 верных первых ответа после одной ошибочной карточки.
    let cur = fixed.state;
    for (let i = 0; i < 24; i += 1) {
      const res = submitAnswer(
        { ...cur, queue: [factKey(9, 9)], current: factKey(9, 9) },
        f99,
        81,
        1000,
        300 + i,
      );
      cur = res.state;
    }

    expect(cur.firstAttempts).toBe(25);
    expect(cur.errors).toBe(1);
    expect(cur.status).toBe('finished');
    expect(cur.height).toBe(heightFor(1, 25));
    expect(cur.height).toBe(23);
  });

  it('три неверных коррекции не роняют высоту и не закрывают карточку', () => {
    const state: RunState = { ...base(), awaitingCorrection: true, correctionStage: 0 };
    let cur = submitAnswer(state, f78, 1, 1000, 100);
    expect(cur.state.height).toBe(10);
    expect(cur.state.correctionStage).toBe(1);
    expect(cur.result.cardClosed).toBe(false);

    cur = submitAnswer(cur.state, cur.fact, 2, 1000, 200);
    expect(cur.state.correctionStage).toBe(2);
    expect(cur.state.height).toBe(10);

    cur = submitAnswer(cur.state, cur.fact, 3, 1000, 300);
    expect(cur.state.correctionStage).toBe(3);
    expect(cur.state.height).toBe(10);
    expect(cur.state.awaitingCorrection).toBe(true);
    expect(cur.result.cardClosed).toBe(false);
    expect(cur.state.current).toBe(factKey(7, 8));

    const closed = submitAnswer(cur.state, cur.fact, 56, 900, 400);
    expect(closed.result.correct).toBe(true);
    expect(closed.state.height).toBe(11);
    expect(closed.result.cardClosed).toBe(true);
    expect(closed.state.current).toBe(factKey(9, 9));
  });

  it('быстрый верный ответ (<600 мс) не увеличивает серию', () => {
    const state: RunState = { ...base(), streak: 3 };

    const fast = submitAnswer(state, f78, 56, 300, 100);
    expect(fast.result.correct).toBe(true);
    expect(fast.state.streak).toBe(3);
    expect(fast.state.points).toBe(answerPoints(3, 300));

    const normal = submitAnswer(state, f78, 56, 1200, 100);
    expect(normal.state.streak).toBe(4);
    expect(normal.state.points).toBe(answerPoints(4, 1200));
  });

  it('25-я неверная первая + верная коррекция закрывает забег на height 23', () => {
    // 24 верных первых ответа: высота 24.
    const mid: RunState = {
      ...base(),
      height: 24,
      heightRaw: 24,
      firstAttempts: 24,
      correctFirst: 24,
      queue: [factKey(7, 8)],
      current: factKey(7, 8),
    };

    const wrong = submitAnswer(mid, f78, 1, 1200, 100);
    expect(wrong.state.firstAttempts).toBe(25);
    expect(wrong.state.height).toBe(22);
    expect(wrong.state.status).toBe('active');
    expect(wrong.state.awaitingCorrection).toBe(true);
    expect(wrong.result.cardClosed).toBe(false);

    const fixed = submitAnswer(wrong.state, wrong.fact, 56, 800, 200);
    expect(fixed.result.source).toBe('correction');
    expect(fixed.result.correct).toBe(true);
    expect(fixed.state.awaitingCorrection).toBe(false);
    expect(fixed.state.firstAttempts).toBe(25);
    expect(fixed.state.height).toBe(23);
    expect(fixed.result.cardClosed).toBe(true);
    expect(fixed.state.status).toBe('finished');
  });

  it('25-я неверная + неверная коррекция оставляет забег активным', () => {
    const mid: RunState = {
      ...base(),
      height: 24,
      heightRaw: 24,
      firstAttempts: 24,
      correctFirst: 24,
      queue: [factKey(7, 8)],
      current: factKey(7, 8),
    };

    const wrong = submitAnswer(mid, f78, 1, 1200, 100);
    const stillWrong = submitAnswer(wrong.state, wrong.fact, 2, 900, 200);

    expect(stillWrong.result.source).toBe('correction');
    expect(stillWrong.result.correct).toBe(false);
    expect(stillWrong.state.status).toBe('active');
    expect(stillWrong.state.awaitingCorrection).toBe(true);
    expect(stillWrong.state.firstAttempts).toBe(25);
    expect(stillWrong.state.height).toBe(22);
    expect(stillWrong.result.cardClosed).toBe(false);
    expect(stillWrong.result.showAnswer).toBe(true);
  });
});

describe('challenge', () => {
  it('seed зависит от UTC-даты, но не от времени суток', () => {
    const day1 = Date.UTC(2026, 0, 10, 12);
    const day1later = Date.UTC(2026, 0, 10, 23);
    const day2 = Date.UTC(2026, 0, 11, 0);

    expect(utcDate(day1)).toBe('2026-01-10');
    expect(challengeSeed(day1)).toBe(challengeSeed(day1later));
    expect(challengeSeed(day1)).not.toBe(challengeSeed(day2));

    const queue = makeDailyQueue(createFacts(), day1);
    expect(queue).toHaveLength(25);
    expect(new Set(queue).size).toBe(25);
  });
});

describe('tasks', () => {
  it('table_mastery прогресс и жизненный цикл купона', () => {
    const now = Date.UTC(2026, 0, 1);
    const facts = createFacts().map((fact) =>
      fact.a === 7 || fact.b === 7 ? { ...fact, k: 0.5 } : fact,
    );

    const task = createTask('table_mastery', { table: 7, target: 1 }, now);
    expect(task.status).toBe('active');
    expect(task.progress).toBe(0);

    const updated = updateTask(task, facts);
    expect(updated.progress).toBeCloseTo(0.5, 5);

    const done = completeTask(updated, now + 1);
    expect(done.status).toBe('done');
    expect(done.completedAt).toBe(now + 1);

    const coupon = issueCoupon(done, now + 2);
    expect(coupon.status).toBe('issued');
    expect(coupon.taskId).toBe(done.id);
    expect(coupon.code).toMatch(/^ZUBR-/);

    const confirmed = confirmCoupon(coupon, now + 3);
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.confirmedAt).toBe(now + 3);

    const redeemed = redeemCoupon(confirmed, now + 4);
    expect(redeemed.status).toBe('redeemed');
    expect(redeemed.redeemedAt).toBe(now + 4);
  });
});
