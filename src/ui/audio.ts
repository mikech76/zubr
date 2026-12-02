import type { PhraseStyle, Settings } from '../domain/types';

export type ToneKind = 'correct' | 'wrong' | 'tap' | 'win';

let soundEnabled = true;
let vibrationEnabled = true;
let phraseStyle: PhraseStyle = 'traditional';
let voiceId = '';

/** Применить настройки звука, вибрации, стиля и голоса из профиля. */
export function configureAudio(
  settings: Pick<Settings, 'sound' | 'vibration' | 'phraseStyle' | 'voiceId'>,
): void {
  soundEnabled = settings.sound;
  vibrationEnabled = settings.vibration;
  phraseStyle = settings.phraseStyle ?? 'traditional';
  voiceId = settings.voiceId ?? '';
}

/** Включён ли звук (для тестов/подсказок интерфейса). */
export function isSoundEnabled(): boolean {
  return soundEnabled;
}

const UNITS = [
  'ноль',
  'один',
  'два',
  'три',
  'четыре',
  'пять',
  'шесть',
  'семь',
  'восемь',
  'девять',
  'десять',
  'одиннадцать',
  'двенадцать',
  'тринадцать',
  'четырнадцать',
  'пятнадцать',
  'шестнадцать',
  'семнадцать',
  'восемнадцать',
  'девятнадцать',
] as const;

const TENS: Record<number, string> = {
  2: 'двадцать',
  3: 'тридцать',
  4: 'сорок',
  5: 'пятьдесят',
  6: 'шестьдесят',
  7: 'семьдесят',
  8: 'восемьдесят',
  9: 'девяносто',
};

/**
 * Русское числительное 0–100.
 * Исключения: 11–19, 20, 30, 40, 90, 100.
 */
export function ruNumber(n: number): string {
  const value = Math.trunc(n);
  if (!Number.isFinite(value)) return String(n);
  if (value < 0 || value > 100) return String(n);
  if (value === 100) return 'сто';
  if (value < 20) return UNITS[value] ?? String(value);

  const tens = Math.floor(value / 10);
  const units = value % 10;
  const tensWord = TENS[tens] ?? String(tens * 10);
  return units === 0 ? tensWord : `${tensWord} ${UNITS[units]}`;
}

/** Форма множителя для традиционной озвучки: «пятью восемь». */
export const MULTIPLIER_FORM: Record<number, string> = {
  2: 'дважды',
  3: 'трижды',
  4: 'четырежды',
  5: 'пятью',
  6: 'шестью',
  7: 'семью',
  8: 'восемью',
  9: 'девятью',
};

/** Вопрос примера в выбранном стиле. */
export function questionPhrase(a: number, b: number, style: PhraseStyle = 'traditional'): string {
  if (style === 'modern') return `${ruNumber(a)} умножить на ${ruNumber(b)}`;
  if (style === 'short') return `${ruNumber(a)} на ${ruNumber(b)}`;
  return `${MULTIPLIER_FORM[a] ?? ruNumber(a)} ${ruNumber(b)}`;
}

/** Фраза верного ответа в выбранном стиле. */
export function answerPhrase(
  a: number,
  b: number,
  c: number,
  style: PhraseStyle = 'traditional',
): string {
  if (style === 'modern') {
    return `${ruNumber(a)} умножить на ${ruNumber(b)} равно ${ruNumber(c)}`;
  }
  return `${questionPhrase(a, b, style)} — ${ruNumber(c)}`;
}

let cachedVoices: SpeechSynthesisVoice[] = [];

function russianVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    const synth = window.speechSynthesis;
    if (!synth) return [];
    let voices = synth.getVoices();
    if (voices.length > 0) cachedVoices = voices;
    else if (cachedVoices.length > 0) voices = cachedVoices;
    return voices.filter((voice) => voice.lang.toLowerCase().startsWith('ru'));
  } catch {
    return [];
  }
}

const PREFERRED_VOICE_MARKERS = [
  'google',
  'neural',
  'natural',
  'svetlana',
  'dariya',
  'yandex',
  'milena',
  'irina',
];

function pickVoice(): SpeechSynthesisVoice | null {
  const ru = russianVoices();
  if (voiceId) {
    const exact = ru.find((voice) => voice.voiceURI === voiceId || voice.name === voiceId);
    if (exact) return exact;
  }
  for (const marker of PREFERRED_VOICE_MARKERS) {
    const match = ru.find((voice) => voice.name.toLowerCase().includes(marker));
    if (match) return match;
  }
  return ru[0] ?? null;
}

/** Русские голоса устройства для выбора в настройках. */
export function listRussianVoices(): Array<{ id: string; name: string; default: boolean }> {
  return russianVoices().map((voice) => ({
    id: voice.voiceURI || voice.name,
    name: voice.name,
    default: voice.default,
  }));
}

/** Озвучить текст по-русски, если звук включён и браузер умеет. */
export function speak(text: string): void {
  if (!soundEnabled || !text) return;
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ru-RU';
    utterance.rate = 0.95;
    utterance.pitch = 1.05;
    const voice = pickVoice();
    if (voice) utterance.voice = voice;
    synth.speak(utterance);
  } catch {
    // отсутствие озвучки не ломает игру
  }
}

/** Озвучить уравнение целиком в текущем стиле. */
export function speakAnswer(a: number, b: number, c: number): void {
  speak(answerPhrase(a, b, c, phraseStyle));
}

/** Озвучить только вопрос примера в текущем стиле. */
export function speakQuestion(a: number, b: number): void {
  speak(questionPhrase(a, b, phraseStyle));
}

/** Остановить речь (например, при выходе из забега). */
export function stopSpeech(): void {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // игнорируем
  }
}

let audioContext: AudioContext | null = null;

type AudioContextCtor = typeof AudioContext;

function getAudioContext(): AudioContext | null {
  if (!soundEnabled || typeof window === 'undefined') return null;
  if (audioContext) {
    if (audioContext.state === 'suspended') void audioContext.resume();
    return audioContext;
  }

  const ctor = (window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext) as
    | AudioContextCtor
    | undefined;
  if (!ctor) return null;

  try {
    audioContext = new ctor();
    return audioContext;
  } catch {
    return null;
  }
}

function beep(
  context: AudioContext,
  frequency: number,
  when: number,
  duration: number,
  volume: number,
): void {
  const start = context.currentTime + when;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + duration + 0.03);
}

/** Короткий сигнал результата. */
export function tone(kind: ToneKind): void {
  const context = getAudioContext();
  if (!context) return;
  try {
    switch (kind) {
      case 'correct':
        beep(context, 660, 0, 0.14, 0.07);
        beep(context, 880, 0.1, 0.16, 0.07);
        break;
      case 'wrong':
        beep(context, 300, 0, 0.14, 0.07);
        beep(context, 200, 0.12, 0.18, 0.07);
        break;
      case 'tap':
        beep(context, 520, 0, 0.05, 0.025);
        break;
      case 'win':
        beep(context, 523, 0, 0.13, 0.07);
        beep(context, 659, 0.12, 0.13, 0.07);
        beep(context, 784, 0.24, 0.14, 0.07);
        beep(context, 1047, 0.36, 0.22, 0.07);
        break;
    }
  } catch {
    // звук — необязательный канал
  }
}

/** Вибрация, если включена и поддерживается. */
export function vibrate(pattern: number | number[]): void {
  if (!vibrationEnabled) return;
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    navigator.vibrate(pattern);
  } catch {
    // вибрация — необязательный канал
  }
}
