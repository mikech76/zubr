function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Множитель комбо за текущую серию верных ответов. */
export function comboMult(streak: number): number {
  return 1 + 0.1 * Math.min(streak, 10);
}

/** Множитель скорости ответа. */
export function speedFactor(ms: number): number {
  if (ms < 600) return 0.25;
  return clamp(1 + (2000 - ms) / 4000, 0.75, 1.35);
}

/** Очки за один верный ответ. */
export function answerPoints(streak: number, ms: number): number {
  return Math.round(10 * comboMult(streak) * speedFactor(ms));
}

/** Точность первых ответов (0..1). */
export function accuracy(firstCorrect: number, firstAttempts: number): number {
  if (firstAttempts <= 0) return 0;
  return firstCorrect / firstAttempts;
}

/** Бонус за точность в конце забега. */
export function accuracyBonus(firstAttempts: number, acc: number): number {
  if (firstAttempts < 15) return 0;
  return Math.round(200 * acc);
}
