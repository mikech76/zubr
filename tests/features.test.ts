import { describe, expect, it } from 'vitest';
import { createFacts } from '../src/domain/facts';
import { applyAnswer } from '../src/domain/mastery';
import { MAP_TABLES, starsForK, tableAverageK, tableProgress } from '../src/domain/map';
import { factTotals, overallAverageK, recentAccuracy, weakFacts } from '../src/domain/report';
import {
  advanceTasks,
  createTask,
  endOfWeekUtc,
  expireTasks,
  normalizeRewardText,
} from '../src/domain/tasks';
import { makeTrainingQueue, trainingPool } from '../src/domain/training';
import { utcDate } from '../src/domain/challenge';
import { getSkin, isSkinId } from '../src/ui/skins';
import type { Fact } from '../src/domain/types';

function withK(facts: Fact[], a: number, b: number, k: number): Fact[] {
  return facts.map((fact) =>
    fact.a === a && fact.b === b ? { ...fact, k } : fact,
  );
}

describe('map / stars', () => {
  it('считает средний K по таблице и пороги звёзд', () => {
    expect(starsForK(0.49)).toBe(0);
    expect(starsForK(0.5)).toBe(1);
    expect(starsForK(0.7)).toBe(2);
    expect(starsForK(0.85)).toBe(3);
    expect(starsForK(Number.NaN)).toBe(0);

    const facts = createFacts().map((fact) =>
      fact.a === 7 || fact.b === 7 ? { ...fact, k: 0.8 } : fact,
    );
    expect(tableAverageK(facts, 7)).toBeCloseTo(0.8, 5);
    expect(tableAverageK([], 7)).toBe(0);
  });

  it('возвращает все восемь склонов и звёзды', () => {
    const rows = tableProgress(createFacts());
    expect(rows).toHaveLength(8);
    expect(rows.map((row) => row.table)).toEqual([...MAP_TABLES]);
    expect(rows.every((row) => row.stars === 0)).toBe(true);
    expect(rows.every((row) => row.facts === 15)).toBe(true);
  });
});

describe('report aggregates', () => {
  it('суммирует ответы, корректировки и подсказки', () => {
    const facts = createFacts().map((fact, index) => ({
      ...fact,
      attempts: index === 0 ? 3 : 0,
      corrections: index === 0 ? 2 : 0,
      hints: index === 1 ? 4 : 0,
    }));
    expect(factTotals(facts)).toEqual({ answers: 3, corrections: 2, hints: 4 });
  });

  it('находит 5 самых слабых фактов и среднюю точность', () => {
    let facts = createFacts();
    facts = withK(facts, 2, 2, 0.05);
    facts = withK(facts, 3, 3, 0.4);
    facts = withK(facts, 4, 4, 0.1);
    facts = withK(facts, 5, 5, 0.3);

    const weak = weakFacts(facts, 5);
    expect(weak).toHaveLength(5);
    expect(weak[0]).toEqual({ a: 2, b: 2, k: 0.05, medianTimeMs: 0 });
    expect(weak[1]?.a).toBe(4);

    expect(overallAverageK([])).toBe(0);
    expect(recentAccuracy([])).toBe(0);
    expect(recentAccuracy([{ accuracy: 1 }, { accuracy: 0.5 }], 1)).toBe(1);
    expect(recentAccuracy([{ accuracy: 1 }, { accuracy: 0.5 }], 10)).toBe(0.75);
  });
});

describe('reward text', () => {
  it('пустой ввод не подтверждается и не подменяется текстом купона', () => {
    expect(normalizeRewardText('')).toBeNull();
    expect(normalizeRewardText('   ')).toBeNull();
    expect(normalizeRewardText('  мороженое  ')).toBe('мороженое');
  });
});

describe('task progress', () => {
  it('weekly_points копит очки и закрывает задание с купоном', () => {
    const now = Date.UTC(2026, 0, 5);
    const task = createTask('weekly_points', { target: 100, days: 3 }, now);
    expect(task.expiresAt).toBe(now + 3 * 24 * 60 * 60 * 1000);

    const first = advanceTasks([task], createFacts(), {
      points: 60,
      accuracy: 0.9,
      at: now + 10,
    });
    expect(first.tasks[0]?.status).toBe('active');
    expect(first.tasks[0]?.progress).toBeCloseTo(0.6, 5);
    expect(first.coupons).toHaveLength(0);

    const second = advanceTasks(first.tasks, createFacts(), {
      points: 50,
      accuracy: 0.9,
      at: now + 20,
    });
    expect(second.tasks[0]?.status).toBe('done');
    expect(second.tasks[0]?.couponId).not.toBeNull();
    expect(second.coupons).toHaveLength(1);
    expect(second.coupons[0]?.taskId).toBe(task.id);
  });

  it('accuracy_runs засчитывает только точные забеги', () => {
    const now = Date.UTC(2026, 0, 5);
    const task = createTask('accuracy_runs', { target: 70, days: 7 }, now);

    const miss = advanceTasks([task], createFacts(), {
      points: 0,
      accuracy: 0.69,
      at: now + 1,
    });
    expect(miss.tasks[0]?.params.count).toBe(0);

    let current = miss.tasks;
    for (let i = 0; i < 3; i += 1) {
      current = advanceTasks(current, createFacts(), {
        points: 0,
        accuracy: 0.7,
        at: now + 2 + i,
      }).tasks;
    }
    expect(current[0]?.status).toBe('done');
    expect(current[0]?.progress).toBe(1);
  });

  it('table_mastery считается по фактам и архивирует просроченные', () => {
    const now = Date.UTC(2026, 0, 5);
    const facts = createFacts().map((fact) =>
      fact.a === 6 || fact.b === 6 ? { ...fact, k: 0.85 } : fact,
    );
    const task = createTask('table_mastery', { table: 6, target: 0.85, days: 14 }, now);
    const result = advanceTasks([task], facts, {
      points: 0,
      accuracy: 0,
      at: now + 1,
    });
    expect(result.tasks[0]?.status).toBe('done');
    expect(result.coupons).toHaveLength(1);

    const archived = expireTasks(
      [createTask('accuracy_runs', { target: 60, days: 1 }, now)],
      now + 2 * 24 * 60 * 60 * 1000,
    );
    expect(archived[0]?.status).toBe('archived');
  });

  it('конец недели — воскресенье 23:59:59.999 UTC', () => {
    const wednesday = Date.UTC(2026, 0, 7, 12);
    const end = endOfWeekUtc(wednesday);
    const date = new Date(end);
    expect(date.getUTCDay()).toBe(0);
    expect(date.getUTCHours()).toBe(23);
    expect(date.getUTCMinutes()).toBe(59);
  });
});

describe('training queue', () => {
  it('фильтрует факты по выбранным таблицам', () => {
    const pool = trainingPool(createFacts(), [2]);
    expect(pool).toHaveLength(15);
    expect(pool.every((key) => key.startsWith('2x') || key.endsWith('x2'))).toBe(true);
    expect(trainingPool(createFacts(), [])).toHaveLength(64);
  });

  it('по возрастанию идёт детерминированно, вперемешку — без потери факторов', () => {
    const asc = makeTrainingQueue(createFacts(), [3], 40, 'asc', 1);
    expect(asc).toHaveLength(40);
    expect(asc[0]).toBe('2x3');
    expect(asc[1]).toBe('3x2');
    expect(asc[2]).toBe('3x3');

    const mixedA = makeTrainingQueue(createFacts(), [3, 4], 20, 'mixed', 42);
    const mixedB = makeTrainingQueue(createFacts(), [3, 4], 20, 'mixed', 42);
    expect(mixedA).toEqual(mixedB);
    expect(mixedA).toHaveLength(20);

    const allowed = new Set(trainingPool(createFacts(), [3, 4]));
    expect(mixedA.every((key) => allowed.has(key))).toBe(true);
  });
});

describe('challenge date', () => {
  it('UTC-дата меняется на границе суток', () => {
    expect(utcDate(Date.UTC(2026, 0, 10, 23, 59))).toBe('2026-01-10');
    expect(utcDate(Date.UTC(2026, 0, 11, 0, 0))).toBe('2026-01-11');
  });
});

describe('skins', () => {
  it('по умолчанию зубр и безопасный откат', () => {
    expect(isSkinId('zubr')).toBe(true);
    expect(isSkinId('rocket')).toBe(true);
    expect(isSkinId('hero')).toBe(true);
    expect(isSkinId('other')).toBe(false);
    expect(getSkin(undefined).id).toBe('zubr');
    expect(getSkin('rocket').character).toBe('🚀');
    expect(getSkin('bad').id).toBe('zubr');
  });
});

describe('headless flow', () => {
  it('профиль → тренировка → карта → задание → отчёт', () => {
    let facts = createFacts();
    const queue = makeTrainingQueue(facts, [7], 10, 'asc', 2026);
    expect(queue).toHaveLength(10);

    for (const key of queue) {
      const [a, b] = key.split('x').map(Number) as [number, number];
      const fact = facts.find((item) => item.a === a && item.b === b);
      expect(fact).toBeDefined();
      const updated = applyAnswer(fact as Fact, {
        correct: true,
        source: 'first',
        elapsedMs: 1000,
        at: 1,
      });
      facts = facts.map((item) =>
        item.a === a && item.b === b ? updated : item,
      );
    }

    const row = tableProgress(facts).find((item) => item.table === 7);
    expect(row && row.avgK).toBeGreaterThan(0.2);
    expect(row && row.stars).toBeGreaterThanOrEqual(0);
    expect(overallAverageK(facts)).toBeGreaterThan(0.2);

    const task = createTask('table_mastery', { table: 7, target: 0.5, days: 14 }, 1);
    const advanced = advanceTasks([task], facts, {
      points: 120,
      accuracy: 1,
      at: 2,
    });
    expect(advanced.tasks[0]?.progress).toBeGreaterThan(0);

    expect(weakFacts(facts, 5)).toHaveLength(5);
    expect(factTotals(facts).answers).toBe(10);
    expect(recentAccuracy([{ accuracy: 0.8 }], 10)).toBe(0.8);
  });
});
