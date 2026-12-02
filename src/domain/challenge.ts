import type { Fact, FactKey } from './types';
import { hash32 } from './rng';
import { makeQueue } from './selection';

/** UTC-дата в формате YYYY-MM-DD. */
export function utcDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Детерминированный seed дневного челленджа. */
export function challengeSeed(now: number, version = 'v1'): number {
  return hash32(`challenge|${utcDate(now)}|${version}|zubr-daily-v1`);
}

/** 25 уникальных фактов на текущий UTC-день. */
export function makeDailyQueue(facts: readonly Fact[], now: number): FactKey[] {
  return makeQueue(facts, challengeSeed(now), 25);
}
