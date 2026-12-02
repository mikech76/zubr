import type { Coupon, Fact, Task, TaskKind } from './types';
import { hash32 } from './rng';

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Максимум одновременно активных заданий. */
export const MAX_ACTIVE_TASKS = 3;

/** Конец текущей недели (воскресенье 23:59:59.999 UTC). */
export function endOfWeekUtc(now: number): number {
  const date = new Date(now);
  const day = date.getUTCDay();
  const daysToMonday = ((8 - day) % 7) || 7;
  return (
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + daysToMonday,
    ) - 1
  );
}

/** Создать активное задание. `params.days` задаёт срок в днях. */
export function createTask(
  kind: TaskKind,
  params: Record<string, number>,
  now: number,
): Task {
  const id = `task_${kind}_${hash32(`${kind}|${JSON.stringify(params)}|${now}`).toString(36)}`;
  const days = params.days;
  const expiresAt =
    typeof days === 'number' && days > 0 ? now + days * DAY_MS : null;
  return {
    id,
    kind,
    params: { ...params },
    progress: 0,
    status: 'active',
    createdAt: now,
    completedAt: null,
    expiresAt,
    couponId: null,
  };
}

/** Сколько заданий сейчас активно. */
export function activeTaskCount(tasks: readonly Task[]): number {
  return tasks.filter((task) => task.status === 'active').length;
}

/** Просроченные активные задания уходят в архив. */
export function expireTasks(tasks: readonly Task[], now: number): Task[] {
  return tasks.map((task) => {
    if (
      task.status === 'active' &&
      task.expiresAt !== null &&
      task.expiresAt <= now
    ) {
      return { ...task, status: 'archived' as const };
    }
    return task;
  });
}

export interface RunSummary {
  points: number;
  /** Точность забега 0..1. */
  accuracy: number;
  at: number;
}

export interface TaskAdvance {
  tasks: Task[];
  coupons: Coupon[];
}

/**
 * Продвинуть задания после забега/челленджа.
 * - `weekly_points` копит очки;
 * - `accuracy_runs` засчитывает забег при достижении порога;
 * - `table_mastery` пересчитывается по фактам.
 * Выполненное задание закрывается и получает один купон.
 */
export function advanceTasks(
  tasks: readonly Task[],
  facts: readonly Fact[],
  summary: RunSummary,
): TaskAdvance {
  const coupons: Coupon[] = [];
  const at = summary.at;
  const points = Math.max(0, Math.round(summary.points));

  const nextTasks = tasks.map((task) => {
    if (task.status !== 'active') return task;

    let next = task;

    if (task.kind === 'weekly_points') {
      const total = (task.params.points ?? 0) + points;
      next = { ...task, params: { ...task.params, points: total } };
      next = updateTask(next, facts);
    } else if (task.kind === 'accuracy_runs') {
      const targetPercent = task.params.target ?? 0;
      const hit =
        targetPercent > 0 && summary.accuracy >= targetPercent / 100;
      const count = (task.params.count ?? 0) + (hit ? 1 : 0);
      next = { ...task, params: { ...task.params, count } };
      next = updateTask(next, facts);
    } else {
      next = updateTask(next, facts);
    }

    if (next.status === 'active' && next.progress >= 0.999999) {
      next = completeTask(next, at);
      const coupon = issueCoupon(next, at);
      next = { ...next, couponId: coupon.id };
      coupons.push(coupon);
    }

    return next;
  });

  return { tasks: nextTasks, coupons };
}

/**
 * Пересчитать прогресс задания (0..1).
 *
 * - `table_mastery`: средний K по таблице / целевой K (`params.target`);
 * - `weekly_points`: `params.points / params.target`;
 * - `accuracy_runs`: `params.count / 3`.
 */
export function updateTask(task: Task, profileFacts: readonly Fact[]): Task {
  if (task.status !== 'active') return task;

  let progress = task.progress;

  switch (task.kind) {
    case 'table_mastery': {
      const table = task.params.table ?? 0;
      const target = task.params.target ?? 0.85;
      const relevant = profileFacts.filter(
        (fact) => fact.a === table || fact.b === table,
      );
      const avgK =
        relevant.length > 0
          ? relevant.reduce((sum, fact) => sum + fact.k, 0) / relevant.length
          : 0;
      progress = target > 0 ? clamp01(avgK / target) : avgK;
      break;
    }
    case 'weekly_points': {
      const target = task.params.target ?? 1;
      const points = task.params.points ?? 0;
      progress = target > 0 ? clamp01(points / target) : 0;
      break;
    }
    case 'accuracy_runs': {
      const count = task.params.count ?? 0;
      progress = clamp01(count / 3);
      break;
    }
  }

  return { ...task, progress };
}

/** Закрыть задание. */
export function completeTask(task: Task, now: number): Task {
  return { ...task, status: 'done', completedAt: now, progress: 1 };
}

/** Выпустить купон по выполненному заданию. */
export function issueCoupon(task: Task, now: number): Coupon {
  const codeBody = hash32(`${task.id}|${now}|code`)
    .toString(36)
    .toUpperCase()
    .padEnd(8, '0')
    .slice(0, 8);
  return {
    id: `coupon_${hash32(`${task.id}|${now}`).toString(36)}`,
    taskId: task.id,
    rewardText: `Награда за задание ${task.kind}`,
    code: `ZUBR-${codeBody}`,
    issuedAt: now,
    confirmedAt: null,
    redeemedAt: null,
    status: 'issued',
  };
}

/**
 * Очистить введённый текст награды: пустой/пробельный ввод → `null`.
 * Иначе — обрезанный до 60 символов текст.
 */
export function normalizeRewardText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 60) : null;
}

/** Подтвердить купон (например, после визита). Текст награды ≤ 60 символов. */
export function confirmCoupon(
  coupon: Coupon,
  now: number,
  rewardText?: string,
): Coupon {
  const normalized = normalizeRewardText(rewardText ?? '');
  return {
    ...coupon,
    status: 'confirmed',
    confirmedAt: now,
    rewardText: normalized ?? coupon.rewardText,
  };
}

/** Погасить купон. */
export function redeemCoupon(coupon: Coupon, now: number): Coupon {
  return { ...coupon, status: 'redeemed', redeemedAt: now };
}
