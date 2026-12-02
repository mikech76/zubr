/**
 * Чистые типы домена игры «Зубрёжик».
 * Без DOM, без побочных эффектов.
 */

/** Ключ факта вида `"7x8"`. */
export type FactKey = string;

/** Источник попытки ответа. */
export type AttemptSource = 'first' | 'hint' | 'auto' | 'correction';

/** Состояние освоенности отдельного факта умножения. */
export interface Fact {
  a: number;
  b: number;
  /** Коэффициент знания, 0.02..0.98. */
  k: number;
  attempts: number;
  corrections: number;
  confidentCorrect: number;
  hints: number;
  /** Экспоненциальное среднее времени ответа (только first). */
  medianTimeMs: number;
  lastSeenAt: number | null;
  reviewStage: number;
}

/** Одна попытка ответа. */
export interface Attempt {
  factKey: FactKey;
  value: number | null;
  correct: boolean;
  source: AttemptSource;
  elapsedMs: number;
  at: number;
}

/** Режим забега. */
export type RunMode = 'run' | 'training' | 'challenge';

/** Состояние забега. */
export interface RunState {
  id: string;
  mode: RunMode;
  queue: FactKey[];
  current: FactKey | null;
  firstAttempts: number;
  errors: number;
  /** Отображаемая высота, всегда 0…25. */
  height: number;
  /**
   * Сырая высота без нижней границы: штраф за ошибку не «сгорает» на нуле,
   * а переносится долгом. `height = max(0, heightRaw)`.
   */
  heightRaw?: number;
  points: number;
  streak: number;
  maxStreak: number;
  correctFirst: number;
  correctionStage: 0 | 1 | 2 | 3;
  awaitingCorrection: boolean;
  status: 'active' | 'finished';
  startedAt: number;
  elapsedMs: number;
}

/** Стиль проговаривания таблицы умножения. */
export type PhraseStyle = 'traditional' | 'modern' | 'short';

/** Пользовательские настройки. */
export interface Settings {
  locale: 'ru' | 'en';
  sound: boolean;
  vibration: boolean;
  reducedMotion: boolean;
  /** Как читать примеры: «пятью пять», «пять умножить на пять» или «пять на пять». */
  phraseStyle: PhraseStyle;
  /** `voiceURI`/`name` голоса; пустая строка — авто (лучший русский). */
  voiceId: string;
}

/** Вид задания. */
export type TaskKind = 'table_mastery' | 'accuracy_runs' | 'weekly_points';

/** Задание за награду. */
export interface Task {
  id: string;
  kind: TaskKind;
  params: Record<string, number>;
  progress: number;
  status: 'active' | 'done' | 'archived';
  createdAt: number;
  completedAt: number | null;
  expiresAt: number | null;
  couponId: string | null;
}

/** Купон на награду. */
export interface Coupon {
  id: string;
  taskId: string;
  rewardText: string;
  code: string;
  issuedAt: number;
  confirmedAt: number | null;
  redeemedAt: number | null;
  status: 'issued' | 'confirmed' | 'redeemed';
}
