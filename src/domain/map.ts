import type { Fact } from './types';

/** Таблицы, которые открыты на карте склонов. */
export const MAP_TABLES = [2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Порог K для одной, двух и трёх звёзд. */
export const STAR_THRESHOLDS = [0.5, 0.7, 0.85] as const;

export type StarCount = 0 | 1 | 2 | 3;

export interface TableProgress {
  table: number;
  avgK: number;
  stars: StarCount;
  facts: number;
}

/** Средний K по таблице: учитываются факты, где число стоит с любой стороны. */
export function tableAverageK(facts: readonly Fact[], table: number): number {
  let sum = 0;
  let count = 0;
  for (const fact of facts) {
    if (fact.a === table || fact.b === table) {
      sum += fact.k;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

export function tableFactCount(facts: readonly Fact[], table: number): number {
  return facts.reduce(
    (count, fact) => count + (fact.a === table || fact.b === table ? 1 : 0),
    0,
  );
}

/** Звёзды по среднему K: 0.5 / 0.7 / 0.85. */
export function starsForK(k: number): StarCount {
  if (!Number.isFinite(k)) return 0;
  if (k >= STAR_THRESHOLDS[2]) return 3;
  if (k >= STAR_THRESHOLDS[1]) return 2;
  if (k >= STAR_THRESHOLDS[0]) return 1;
  return 0;
}

/** Прогресс всех восьми склонов. */
export function tableProgress(facts: readonly Fact[]): TableProgress[] {
  return MAP_TABLES.map((table) => {
    const avgK = tableAverageK(facts, table);
    return {
      table,
      avgK,
      stars: starsForK(avgK),
      facts: tableFactCount(facts, table),
    };
  });
}
