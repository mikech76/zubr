import type { Coupon, Fact, FactKey, PhraseStyle, RunMode, RunState, Task, TaskKind } from '../domain/types';
import { parseFactKey } from '../domain/facts';
import { createRun, submitAnswer } from '../domain/run';
import { applyAnswer } from '../domain/mastery';
import { accuracy, accuracyBonus } from '../domain/scoring';
import { challengeSeed, makeDailyQueue, utcDate } from '../domain/challenge';
import { makeTrainingQueue } from '../domain/training';
import type { TrainingOrder } from '../domain/training';
import { tableProgress } from '../domain/map';
import { factTotals, overallAverageK, recentAccuracy, weakFacts } from '../domain/report';
import {
  MAX_ACTIVE_TASKS,
  activeTaskCount,
  advanceTasks,
  confirmCoupon,
  createTask,
  endOfWeekUtc,
  expireTasks,
  normalizeRewardText,
  redeemCoupon,
} from '../domain/tasks';
import {
  MAX_PROFILES,
  PROFILE_AVATARS,
  PROFILE_LABELS,
  createDefaultDoc,
  createProfileId,
  deleteProfile,
  flushProfiles,
  getActiveProfileId,
  listProfiles,
  loadProfile,
  replaceFact,
  saveProfile,
  setActiveProfileId,
} from '../storage/repository';
import type { ProfileDoc, ProfileMeta, RunRecord } from '../storage/repository';
import {
  answerPhrase,
  configureAudio,
  listRussianVoices,
  speak,
  speakAnswer,
  speakQuestion,
  stopSpeech,
  tone,
  vibrate,
} from './audio';
import { dotGridHtml } from './dots';
import { createKeypad } from './keypad';
import type { KeypadHandle } from './keypad';
import { createMascot } from './mascot';
import { createScene } from './scene';
import type { SceneHandle } from './scene';
import { DEFAULT_SKIN_ID, SKINS, getSkin, isSkinId } from './skins';
import type { SkinConfig } from './skins';

type Screen =
  | 'profiles'
  | 'menu'
  | 'run'
  | 'result'
  | 'settings'
  | 'training'
  | 'trainingDone'
  | 'map'
  | 'tasks'
  | 'report';

interface RunDom {
  example: HTMLElement;
  answer: HTMLElement;
  height: HTMLElement;
  points: HTMLElement;
  streak: HTMLElement;
  time: HTMLElement;
  progress: HTMLElement;
}

interface RunSession {
  run: RunState;
  seed: number;
  cardStart: number;
  buffer: string;
  recording: Array<{ t: number; height: number }>;
  pendingSubmit: boolean;
  locked: boolean;
  ending: boolean;
  ended: boolean;
  autoTimer: number | null;
  showTimer: number | null;
  finishTimer: number | null;
  tickTimer: number | null;
  scene: SceneHandle | null;
  keypad: KeypadHandle | null;
  dom: RunDom | null;
  /** Рабочая копия фактов: вне зачёта не попадает в профиль. */
  facts: Fact[];
  persistFacts: boolean;
  /** Засчитывается ли результат (челлендж дня). */
  credited: boolean;
  /**
   * Снимок состояния перед началом текущей карточки. По таймауту 300 с
   * карточка аннулируется: восстанавливаем высоту, очки, серию, факты и запись.
   */
  cardSnapshot: { run: RunState; facts: Fact[]; recordingLength: number } | null;
}

interface ResultView {
  record: RunRecord;
  bestRun: RunRecord | null;
  newBest: boolean;
  timedOut: boolean;
  mode: RunMode;
  uncredited: boolean;
}

interface TrainingConfig {
  tables: number[];
  order: TrainingOrder;
  length: 10 | 20 | 40;
  hint: boolean;
  autoMs: 0 | 5000;
  repeatMistakes: boolean;
}

interface TrainingDom {
  example: HTMLElement;
  answer: HTMLElement;
  progress: HTMLElement;
  phase: HTMLElement;
  bar: HTMLElement;
  hint: HTMLButtonElement | null;
}

interface TrainingSession {
  config: TrainingConfig;
  queue: FactKey[];
  index: number;
  /** Основная очередь пройдена, идёт повтор ошибочных фактов. */
  inReview: boolean;
  mistakes: FactKey[];
  solved: number;
  total: number;
  buffer: string;
  pendingSubmit: boolean;
  locked: boolean;
  ended: boolean;
  /** Текущий пример ожидает исправления после ошибки. */
  correction: boolean;
  hintUsed: boolean;
  currentKey: FactKey | null;
  cardStart: number;
  autoTimer: number | null;
  showTimer: number | null;
  keypad: KeypadHandle | null;
  dom: TrainingDom | null;
}

const PARENT_SESSION_MS = 10 * 60 * 1000;
const HOLD_MS = 3000;
const CARD_REVEAL_MS = 1700;
const RUN_LIMIT_MS = 300_000;

const DEFAULT_TRAINING: TrainingConfig = {
  tables: [2],
  order: 'mixed',
  length: 10,
  hint: true,
  autoMs: 0,
  repeatMistakes: true,
};

let rootEl: HTMLElement | null = null;
let doc: ProfileDoc | null = null;
let screen: Screen = 'menu';
let profileList: ProfileMeta[] = [];
let runSession: RunSession | null = null;
let trainingSession: TrainingSession | null = null;
let trainingConfig: TrainingConfig = { ...DEFAULT_TRAINING };
let lastTrainingConfig: TrainingConfig | null = null;
let taskDraft: { kind: TaskKind; table: number; target: number } = {
  kind: 'table_mastery',
  table: 7,
  target: 0.7,
};
let lastResult: ResultView | null = null;
let parentUnlockUntil = 0;
let keyboardBound = false;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return char;
    }
  });
}

function makeScreen(html: string): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = html.trim();
  const first = holder.firstElementChild;
  if (!(first instanceof HTMLElement)) {
    throw new Error('Пустой экран');
  }
  return first;
}

function setScreen(element: HTMLElement): void {
  if (!rootEl) return;
  rootEl.replaceChildren(element);
}

function bindActions(container: HTMLElement, actions: Record<string, () => void>): void {
  container.querySelectorAll<HTMLElement>('[data-action]').forEach((element) => {
    const action = element.dataset.action;
    if (!action) return;
    const handler = actions[action];
    if (!handler) return;
    element.addEventListener('click', (event) => {
      event.preventDefault();
      handler();
    });
  });
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function formatScore(value: number): string {
  return String(Math.max(0, Math.round(value)));
}

function applySettings(): void {
  const settings = doc?.settings;
  configureAudio({
    sound: settings?.sound ?? true,
    vibration: settings?.vibration ?? true,
    phraseStyle: settings?.phraseStyle ?? 'traditional',
    voiceId: settings?.voiceId ?? '',
  });
  const reduced = settings?.reducedMotion ?? false;
  document.documentElement.classList.toggle('reduced-motion', reduced);
  applySkin(getSkin(doc?.skinId));
}

function applySkin(skin: SkinConfig): void {
  document.documentElement.style.setProperty('--amber', skin.accent);
  document.documentElement.style.setProperty('--skin-accent', skin.accent);
}

function currentSkin(): SkinConfig {
  return getSkin(doc?.skinId);
}

function mascotInto(parent: HTMLElement, selector: string, size: 'small' | 'medium' | 'large'): void {
  const slot = parent.querySelector<HTMLElement>(selector);
  if (!slot) return;
  const mascot = createMascot(size);
  const character = mascot.querySelector<HTMLElement>('.mascot-character');
  const scarf = mascot.querySelector<HTMLElement>('.mascot-scarf');
  const skin = currentSkin();
  if (character) character.textContent = skin.character;
  if (scarf) scarf.style.background = skin.accent;
  slot.append(mascot);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

export function mountApp(root: HTMLElement): void {
  rootEl = root;
  root.classList.add('app-shell');
  bindKeyboard();
  showLoading();
  void boot();
}

function showLoading(): void {
  const element = makeScreen(`
    <div class="screen boot-screen">
      <div class="boot-mascot"></div>
      <h1 class="logo-word">Зубрёжик</h1>
      <p class="boot-note">Считаем ступеньки…</p>
    </div>
  `);
  mascotInto(element, '.boot-mascot', 'large');
  setScreen(element);
}

async function boot(): Promise<void> {
  try {
    profileList = await listProfiles();
  } catch {
    profileList = [];
  }

  if (profileList.length === 0) {
    screen = 'profiles';
    renderProfilesScreen(true);
    return;
  }

  let activeId: string | null = null;
  try {
    activeId = await getActiveProfileId();
  } catch {
    activeId = null;
  }

  const meta = profileList.find((profile) => profile.id === activeId) ?? profileList[0];
  let loaded: ProfileDoc | null = null;
  try {
    loaded = await loadProfile(meta.id);
  } catch {
    loaded = null;
  }

  if (!loaded) {
    loaded = createDefaultDoc(meta);
    saveProfile(loaded);
  }

  doc = loaded;
  try {
    await setActiveProfileId(meta.id);
  } catch {
    // активный профиль не критичен
  }
  applySettings();
  openMenu();
}

/* ------------------------------------------------------------------ */
/* Menu                                                                */
/* ------------------------------------------------------------------ */

function openMenu(): void {
  screen = 'menu';
  renderMenu();
}

function renderMenu(): void {
  if (!doc) {
    screen = 'profiles';
    renderProfilesScreen(true);
    return;
  }

  const profile = doc.profile;
  const best = doc.bestRun;
  const bestHtml = best
    ? `<div class="best-card">
         <span class="best-medal" aria-hidden="true">🏆</span>
         <span class="best-text">
           <span class="best-caption">Лучший забег</span>
           <strong>${formatScore(best.points)} очков · высота ${best.height}</strong>
         </span>
       </div>`
    : `<div class="best-card is-empty">
         <span class="best-medal" aria-hidden="true">🌱</span>
         <span class="best-text">
           <span class="best-caption">Пока нет рекорда</span>
           <strong>Сыграй первый забег</strong>
         </span>
       </div>`;

  const now = Date.now();
  const today = utcDate(now);
  const challenge = doc.challenges[today];
  const challengeDate = formatChallengeDate(now);
  const challengeHtml = challenge
    ? `<div class="challenge-card is-done">
         <div class="challenge-head">
           <span class="challenge-title">Челлендж дня</span>
           <span class="challenge-badge">Пройден</span>
         </div>
         <span class="challenge-date">${escapeHtml(challengeDate)} · UTC</span>
         <div class="challenge-result">
           <span><strong>${formatScore(challenge.points)}</strong> очков</span>
           <span>высота <strong>${challenge.height}</strong></span>
           <span>точность <strong>${Math.round(challenge.accuracy * 100)}%</strong></span>
         </div>
         <button class="btn btn-ghost challenge-button" type="button" data-action="challenge">
           Вне зачёта
         </button>
       </div>`
    : `<div class="challenge-card">
         <div class="challenge-head">
           <span class="challenge-title">Челлендж дня</span>
           <span class="challenge-badge is-new">25 фактов</span>
         </div>
         <span class="challenge-date">${escapeHtml(challengeDate)} · UTC</span>
         <p class="challenge-note">Один зачётный забег в день. Все игроки получают одинаковые примеры.</p>
         <button class="btn btn-primary challenge-button" type="button" data-action="challenge">
           Играть
         </button>
       </div>`;

  const element = makeScreen(`
    <div class="screen menu-screen">
      <header class="menu-top">
        <button class="profile-chip" type="button" data-action="profiles" aria-label="Сменить профиль">
          <span class="profile-chip-avatar" aria-hidden="true">${escapeHtml(profile.avatarId)}</span>
          <span class="profile-chip-label">${escapeHtml(profile.labelId)}</span>
          <span class="profile-chip-chevron" aria-hidden="true">▾</span>
        </button>
      </header>

      <section class="menu-hero">
        <div class="menu-mascot"></div>
        <h1 class="logo-word">Зубрёжик</h1>
        <p class="menu-tagline">Считай — и поднимайся выше облаков</p>
      </section>

      ${bestHtml}
      ${challengeHtml}

      <nav class="menu-actions" aria-label="Главное меню">
        <button class="menu-button menu-button-primary" type="button" data-action="play">
          <span class="menu-button-icon" aria-hidden="true">▶</span>
          <span class="menu-button-text">
            <strong>Играть</strong>
            <small>Забег на 25 примеров</small>
          </span>
        </button>
        <button class="menu-button" type="button" data-action="training">
          <span class="menu-button-icon" aria-hidden="true">🎯</span>
          <span class="menu-button-text"><strong>Тренировка</strong></span>
        </button>
        <button class="menu-button" type="button" data-action="map">
          <span class="menu-button-icon" aria-hidden="true">🗺️</span>
          <span class="menu-button-text"><strong>Карта</strong></span>
        </button>
        <button class="menu-button" type="button" data-action="tasks">
          <span class="menu-button-icon" aria-hidden="true">🎁</span>
          <span class="menu-button-text"><strong>Задания</strong></span>
        </button>
        <button class="menu-button" type="button" data-action="parents">
          <span class="menu-button-icon" aria-hidden="true">📊</span>
          <span class="menu-button-text"><strong>Родителям</strong></span>
        </button>
        <button class="menu-button" type="button" data-action="settings">
          <span class="menu-button-icon" aria-hidden="true">⚙️</span>
          <span class="menu-button-text"><strong>Настройки</strong></span>
        </button>
        <button class="menu-button menu-button-wide" type="button" data-action="switch-profile">
          <span class="menu-button-icon" aria-hidden="true">👥</span>
          <span class="menu-button-text"><strong>Сменить профиль</strong></span>
        </button>
      </nav>

      <p class="menu-footer">Без рекламы, без интернета. Прогресс хранится на этом устройстве.</p>
    </div>
  `);

  mascotInto(element, '.menu-mascot', 'large');
  bindActions(element, {
    play: startRun,
    challenge: startChallenge,
    training: openTrainingSetup,
    map: openMap,
    tasks: () => withParentGate(openTasks),
    parents: () => withParentGate(openReport),
    settings: openSettings,
    profiles: () => { void openProfiles(false); },
    'switch-profile': () => { void openProfiles(false); },
  });

  setScreen(element);
}

function formatChallengeDate(now: number): string {
  try {
    return new Date(now).toLocaleDateString('ru-RU', {
      day: '2-digit',
      month: 'long',
      timeZone: 'UTC',
    });
  } catch {
    return utcDate(now);
  }
}

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

async function openProfiles(boot: boolean): Promise<void> {
  try {
    profileList = await listProfiles();
  } catch {
    // остаётся текущий список
  }
  screen = 'profiles';
  renderProfilesScreen(boot);
}

function renderProfilesScreen(boot: boolean): void {
  const slots = Array.from({ length: MAX_PROFILES }, (_, index) => profileList[index] ?? null);
  const activeId = doc?.profile.id ?? null;

  const slotsHtml = slots
    .map((profile, index) => {
      if (!profile) {
        return `<button class="profile-slot profile-slot-empty" type="button" data-create>
            <span class="slot-plus" aria-hidden="true">+</span>
            <span class="slot-empty-text">Новый игрок</span>
            <span class="slot-number">место ${index + 1}</span>
          </button>`;
      }
      const active = profile.id === activeId;
      return `<button class="profile-slot${active ? ' is-active' : ''}" type="button"
          data-profile-id="${escapeHtml(profile.id)}"
          aria-label="${escapeHtml(profile.labelId)}, ${active ? 'активный профиль' : 'выбрать профиль'}">
          <span class="slot-avatar" aria-hidden="true">${escapeHtml(profile.avatarId)}</span>
          <span class="slot-label">${escapeHtml(profile.labelId)}</span>
          <span class="slot-badge">${active ? 'Играет' : 'Выбрать'}</span>
        </button>`;
    })
    .join('');

  const element = makeScreen(`
    <div class="screen profiles-screen">
      ${
        boot
          ? ''
          : `<header class="screen-head">
               <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
               <span class="screen-head-title">Профили</span>
               <span class="screen-head-spacer" aria-hidden="true"></span>
             </header>`
      }
      <div class="profiles-intro">
        <h1>${boot ? 'Кто будет играть?' : 'Выбери игрока'}</h1>
        <p>${boot ? 'Создай первый профиль — без имени и регистрации.' : 'Профилей может быть до четырёх.'}</p>
      </div>
      <div class="profiles-grid">${slotsHtml}</div>
      ${boot ? '<p class="profiles-note">Метка и аватар выбираются из готовых вариантов.</p>' : ''}
    </div>
  `);

  element.querySelectorAll<HTMLElement>('[data-profile-id]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.profileId;
      if (id) void activateProfile(id);
    });
  });
  element.querySelectorAll<HTMLElement>('[data-create]').forEach((button) => {
    button.addEventListener('click', () => openProfileCreator());
  });
  bindActions(element, { back: openMenu });

  setScreen(element);
}

async function activateProfile(id: string): Promise<void> {
  let loaded: ProfileDoc | null = null;
  try {
    loaded = await loadProfile(id);
  } catch {
    loaded = null;
  }
  if (!loaded) return;

  doc = loaded;
  try {
    await setActiveProfileId(id);
  } catch {
    // не критично
  }
  applySettings();
  openMenu();
}

function openProfileCreator(): void {
  if (profileList.length >= MAX_PROFILES) return;

  let labelId: string = PROFILE_LABELS[profileList.length % PROFILE_LABELS.length] ?? PROFILE_LABELS[0];
  let avatarId: string = PROFILE_AVATARS[profileList.length % PROFILE_AVATARS.length] ?? PROFILE_AVATARS[0];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal creator-modal" role="dialog" aria-modal="true" aria-labelledby="creator-title">
      <h2 id="creator-title">Новый игрок</h2>
      <p class="modal-sub">Выбери метку и аватар. Вводить имя не нужно.</p>
      <div class="creator-block">
        <span class="creator-caption">Метка</span>
        <div class="creator-labels" role="group" aria-label="Метка профиля"></div>
      </div>
      <div class="creator-block">
        <span class="creator-caption">Аватар</span>
        <div class="creator-avatars" role="group" aria-label="Аватар профиля"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" data-action="cancel">Отмена</button>
        <button class="btn btn-primary" type="button" data-action="create">Создать</button>
      </div>
    </div>
  `;

  const labelsWrap = backdrop.querySelector<HTMLElement>('.creator-labels');
  const avatarsWrap = backdrop.querySelector<HTMLElement>('.creator-avatars');
  if (!labelsWrap || !avatarsWrap) return;

  const labelButtons: HTMLButtonElement[] = [];
  const avatarButtons: HTMLButtonElement[] = [];

  function refresh(): void {
    labelButtons.forEach((button) => {
      const selected = button.dataset.label === labelId;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    avatarButtons.forEach((button) => {
      const selected = button.dataset.avatar === avatarId;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  PROFILE_LABELS.forEach((label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'choice-chip';
    button.dataset.label = label;
    button.textContent = label;
    button.addEventListener('click', () => {
      labelId = label;
      refresh();
    });
    labelsWrap.append(button);
    labelButtons.push(button);
  });

  PROFILE_AVATARS.forEach((avatar) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'choice-avatar';
    button.dataset.avatar = avatar;
    button.textContent = avatar;
    button.setAttribute('aria-label', `Аватар ${avatar}`);
    button.addEventListener('click', () => {
      avatarId = avatar;
      refresh();
    });
    avatarsWrap.append(button);
    avatarButtons.push(button);
  });

  refresh();

  const close = (): void => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKey);

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  backdrop.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.addEventListener('click', close);
  backdrop.querySelector<HTMLButtonElement>('[data-action="create"]')?.addEventListener('click', () => {
    if (profileList.length >= MAX_PROFILES) {
      close();
      return;
    }
    const meta: ProfileMeta = {
      id: createProfileId(),
      labelId,
      avatarId,
      createdAt: Date.now(),
    };
    const created = createDefaultDoc(meta);
    doc = created;
    saveProfile(created);
    close();
    void (async () => {
      try {
        await flushProfiles();
        await setActiveProfileId(meta.id);
        profileList = await listProfiles();
      } catch {
        // продолжаем с локальным документом
      }
      applySettings();
      openMenu();
    })();
  });

  document.body.append(backdrop);
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function openSettings(): void {
  screen = 'settings';
  renderSettings();
}

function renderSettings(): void {
  if (!doc) return;
  const settings = doc.settings;
  const activeSkin = getSkin(doc.skinId);

  const skinsHtml = SKINS.map(
    (skin) => `<button class="skin-chip${skin.id === activeSkin.id ? ' is-selected' : ''}" type="button"
        data-skin-id="${skin.id}" aria-pressed="${skin.id === activeSkin.id}">
        <span class="skin-emoji" aria-hidden="true">${skin.character}</span>
        <span class="skin-title">${escapeHtml(skin.title)}</span>
      </button>`,
  ).join('');

  const styleOptions: Array<{ id: PhraseStyle; title: string; example: string }> = [
    { id: 'traditional', title: 'Традиционный', example: 'пятью пять' },
    { id: 'modern', title: 'Современный', example: 'умножить на' },
    { id: 'short', title: 'Короткий', example: 'пять на пять' },
  ];
  const styleChipsHtml = styleOptions
    .map(
      (option) => `<button class="style-chip${option.id === settings.phraseStyle ? ' is-selected' : ''}" type="button"
        data-phrase-style="${option.id}" aria-pressed="${option.id === settings.phraseStyle}">
        <span class="style-title">${option.title}</span>
        <span class="style-example">${option.example}</span>
      </button>`,
    )
    .join('');

  const voicesHtml = [
    '<option value="">Авто (лучший русский)</option>',
    ...listRussianVoices().map(
      (voice) =>
        `<option value="${escapeHtml(voice.id)}"${voice.id === settings.voiceId ? ' selected' : ''}>${escapeHtml(voice.name)}${voice.default ? ' (по умолчанию)' : ''}</option>`,
    ),
  ].join('');

  const element = makeScreen(`
    <div class="screen settings-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
        <span class="screen-head-title">Настройки</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>

      <div class="settings-list">
        <label class="setting-row">
          <span class="setting-text">
            <span class="setting-title">Звук</span>
            <span class="setting-sub">Озвучка ответов и сигналы</span>
          </span>
          <input class="switch-input" type="checkbox" data-setting="sound" ${settings.sound ? 'checked' : ''}>
          <span class="switch-track" aria-hidden="true"><span></span></span>
        </label>

        <label class="setting-row">
          <span class="setting-text">
            <span class="setting-title">Вибрация</span>
            <span class="setting-sub">Короткий отклик на нажатия</span>
          </span>
          <input class="switch-input" type="checkbox" data-setting="vibration" ${settings.vibration ? 'checked' : ''}>
          <span class="switch-track" aria-hidden="true"><span></span></span>
        </label>

        <label class="setting-row">
          <span class="setting-text">
            <span class="setting-title">Меньше движения</span>
            <span class="setting-sub">Без частиц и долгих анимаций</span>
          </span>
          <input class="switch-input" type="checkbox" data-setting="reducedMotion" ${settings.reducedMotion ? 'checked' : ''}>
          <span class="switch-track" aria-hidden="true"><span></span></span>
        </label>
      </div>

      <div class="settings-section">
        <span class="settings-section-title">Скин</span>
        <p class="settings-section-note">Меняет персонажа, фон и акцент. Правила и очки не меняются.</p>
        <div class="skin-row">${skinsHtml}</div>
      </div>

      <div class="settings-section">
        <span class="settings-section-title">Озвучка</span>
        <p class="settings-section-note">Голос зависит от устройства; записанные паки появятся позже.</p>
        <div class="style-row">${styleChipsHtml}</div>
        <label class="voice-select-row">
          <span class="setting-text">
            <span class="setting-title">Голос</span>
            <span class="setting-sub">Чем читать примеры</span>
          </span>
          <select class="voice-select" data-voice-select>${voicesHtml}</select>
        </label>
      </div>

      <button class="setting-row setting-row-button danger-row" type="button" data-action="delete-profile">
        <span class="setting-text">
          <span class="setting-title">Удалить профиль</span>
          <span class="setting-sub">Прогресс «${escapeHtml(doc.profile.labelId)}» будет стёрт</span>
        </span>
        <span class="danger-icon" aria-hidden="true">🗑️</span>
      </button>

      <p class="settings-note">Настройки сохраняются в профиле «${escapeHtml(doc.profile.labelId)}» на этом устройстве.</p>
    </div>
  `);

  bindActions(element, {
    back: openMenu,
    'delete-profile': () => requestDeleteProfile(),
  });

  element.querySelectorAll<HTMLInputElement>('.switch-input').forEach((input) => {
    input.addEventListener('change', () => {
      if (!doc) return;
      const setting = input.dataset.setting;
      if (setting === 'sound') doc.settings.sound = input.checked;
      else if (setting === 'vibration') doc.settings.vibration = input.checked;
      else if (setting === 'reducedMotion') doc.settings.reducedMotion = input.checked;
      applySettings();
      saveProfile(doc);
      if (setting === 'sound' && input.checked) {
        tone('correct');
        speak('Звук включён');
      }
      if (setting === 'vibration' && input.checked) vibrate(20);
    });
  });

  element.querySelectorAll<HTMLElement>('[data-skin-id]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!doc) return;
      const id = button.dataset.skinId;
      if (!isSkinId(id)) return;
      doc.skinId = id === DEFAULT_SKIN_ID ? DEFAULT_SKIN_ID : id;
      applySettings();
      saveProfile(doc);
      renderSettings();
    });
  });

  element.querySelectorAll<HTMLElement>('[data-phrase-style]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!doc) return;
      const style = button.dataset.phraseStyle;
      if (style !== 'traditional' && style !== 'modern' && style !== 'short') return;
      doc.settings.phraseStyle = style;
      applySettings();
      saveProfile(doc);
      renderSettings();
      speak(answerPhrase(5, 5, 25, style));
    });
  });

  const voiceSelect = element.querySelector<HTMLSelectElement>('[data-voice-select]');
  voiceSelect?.addEventListener('change', () => {
    if (!doc) return;
    doc.settings.voiceId = voiceSelect.value;
    applySettings();
    saveProfile(doc);
    speak(answerPhrase(5, 5, 25, doc.settings.phraseStyle));
  });

  setScreen(element);
}

function requestDeleteProfile(): void {
  if (!doc) return;
  const label = doc.profile.labelId;
  openConfirmDialog({
    title: 'Удалить профиль?',
    text: `Профиль «${label}» и весь его прогресс будут удалены. Это нельзя отменить.`,
    confirmLabel: 'Удалить',
    cancelLabel: 'Отмена',
    danger: true,
    onConfirm: () => { void removeCurrentProfile(); },
  });
}

async function removeCurrentProfile(): Promise<void> {
  if (!doc) return;
  const id = doc.profile.id;
  await deleteProfile(id);
  doc = null;
  applySettings();
  parentUnlockUntil = 0;
  try {
    profileList = await listProfiles();
  } catch {
    profileList = [];
  }
  if (profileList.length === 0) {
    screen = 'profiles';
    renderProfilesScreen(true);
    return;
  }
  await openProfiles(false);
}

/* ------------------------------------------------------------------ */
/* Parent gate                                                         */
/* ------------------------------------------------------------------ */

function withParentGate(action: () => void): void {
  if (Date.now() < parentUnlockUntil) {
    action();
    return;
  }
  openParentGate(action);
}

function openParentGate(action: () => void): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal gate-modal" role="dialog" aria-modal="true" aria-labelledby="gate-title">
      <h2 id="gate-title">Для взрослых</h2>
      <p class="modal-sub">Удерживайте кнопку три секунды, чтобы открыть раздел.</p>
      <button class="hold-button" type="button" data-action="hold">
        <span class="hold-fill" aria-hidden="true"></span>
        <span class="hold-label">Удерживайте 3 секунды</span>
      </button>
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" data-action="cancel">Отмена</button>
      </div>
    </div>
  `;

  const holdButton = backdrop.querySelector<HTMLButtonElement>('[data-action="hold"]');
  const fill = backdrop.querySelector<HTMLElement>('.hold-fill');
  const label = backdrop.querySelector<HTMLElement>('.hold-label');

  let holding = false;
  let startedAt = 0;
  let interval: number | null = null;
  let completed = false;

  const stop = (): void => {
    holding = false;
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
    if (!completed && fill) fill.style.width = '0%';
    if (!completed && label) {
      label.textContent = 'Удерживайте 3 секунды';
      holdButton?.classList.remove('is-holding');
    }
  };

  const finish = (): void => {
    if (completed) return;
    completed = true;
    stop();
    parentUnlockUntil = Date.now() + PARENT_SESSION_MS;
    close();
    action();
  };

  const tick = (): void => {
    if (!holding) return;
    const elapsed = Date.now() - startedAt;
    const progress = Math.min(1, elapsed / HOLD_MS);
    if (fill) fill.style.width = `${Math.round(progress * 100)}%`;
    if (label) label.textContent = `Держите… ${Math.ceil((HOLD_MS - elapsed) / 1000)}`;
    if (progress >= 1) finish();
  };

  const start = (): void => {
    if (holding || completed) return;
    holding = true;
    startedAt = Date.now();
    holdButton?.classList.add('is-holding');
    if (label) label.textContent = 'Держите…';
    interval = window.setInterval(tick, 40);
  };

  const close = (): void => {
    stop();
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if ((event.key === 'Enter' || event.key === ' ') && event.target === holdButton) {
      event.preventDefault();
      if (event.type === 'keydown') start();
    }
  };

  holdButton?.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    start();
  });
  holdButton?.addEventListener('pointerup', stop);
  holdButton?.addEventListener('pointerleave', stop);
  holdButton?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      start();
    }
  });
  holdButton?.addEventListener('keyup', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      stop();
    }
  });
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  document.addEventListener('keydown', onKey);

  backdrop.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.addEventListener('click', close);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  document.body.append(backdrop);
}

/* ------------------------------------------------------------------ */
/* Dialogs                                                             */
/* ------------------------------------------------------------------ */

interface ConfirmOptions {
  title: string;
  text?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}

function openConfirmDialog(options: ConfirmOptions): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <h2 id="confirm-title">${escapeHtml(options.title)}</h2>
      ${options.text ? `<p class="modal-sub">${escapeHtml(options.text)}</p>` : ''}
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" data-action="cancel">${escapeHtml(options.cancelLabel ?? 'Отмена')}</button>
        <button class="btn ${options.danger ? 'btn-danger' : 'btn-primary'}" type="button" data-action="confirm">${escapeHtml(options.confirmLabel)}</button>
      </div>
    </div>
  `;

  const close = (): void => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.addEventListener('click', close);
  backdrop.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.addEventListener('click', () => {
    close();
    options.onConfirm();
  });

  document.body.append(backdrop);
  backdrop.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.focus();
}

function openRewardDialog(couponId: string): void {
  if (!doc) return;
  const coupon = doc.coupons.find((item) => item.id === couponId);
  if (!coupon) return;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="reward-title">
      <h2 id="reward-title">Подтвердить награду</h2>
      <p class="modal-sub">Опишите награду для ребёнка. Не более 60 символов.</p>
      <label class="reward-field">
        <span class="creator-caption">Награда</span>
        <input class="reward-input" type="text" maxlength="60" data-reward-input
          value="${escapeHtml(coupon.rewardText)}" placeholder="Например: мороженое в выходные">
      </label>
      <p class="reward-error" data-reward-error hidden>Напишите награду</p>
      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" data-action="cancel">Отмена</button>
        <button class="btn btn-primary" type="button" data-action="confirm">Подтвердить</button>
      </div>
    </div>
  `;

  const input = backdrop.querySelector<HTMLInputElement>('[data-reward-input]');
  const error = backdrop.querySelector<HTMLElement>('[data-reward-error]');
  const close = (): void => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  const showError = (): void => {
    if (input) {
      input.classList.add('is-invalid');
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      input.select();
    }
    if (error) error.hidden = false;
  };

  input?.addEventListener('input', () => {
    if (!input || input.value.trim().length === 0) return;
    input.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
    if (error) error.hidden = true;
  });

  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.addEventListener('click', close);
  backdrop.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.addEventListener('click', () => {
    if (!doc) return;
    const text = normalizeRewardText(input?.value ?? '');
    if (text === null) {
      showError();
      return;
    }
    const next = confirmCoupon(coupon, Date.now(), text);
    doc.coupons = doc.coupons.map((item) => (item.id === next.id ? next : item));
    saveProfile(doc);
    void flushProfiles();
    close();
    openTasks();
  });

  document.body.append(backdrop);
  input?.focus();
  input?.select();
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

function startRun(): void {
  startRunWith('run');
}

function startChallenge(): void {
  startRunWith('challenge');
}

function startRunWith(mode: RunMode): void {
  if (!doc) return;
  cleanupRun();
  cleanupTraining();
  stopSpeech();

  const now = Date.now();
  const seed = mode === 'challenge' ? challengeSeed(now) : now >>> 0;
  const credited = mode !== 'challenge' || !doc.challenges[utcDate(now)];
  const created = createRun(mode, seed, doc.facts, now);
  if (mode === 'challenge') {
    const daily = makeDailyQueue(doc.facts, now);
    created.run.queue = daily;
    created.run.current = daily[0] ?? null;
  }
  const persistFacts = mode !== 'challenge' || credited;
  const facts = persistFacts ? created.facts : created.facts.map((fact) => ({ ...fact }));
  if (persistFacts) doc.facts = facts;

  runSession = {
    run: created.run,
    seed,
    cardStart: performance.now(),
    buffer: '',
    recording: [],
    pendingSubmit: false,
    locked: false,
    ending: false,
    ended: false,
    autoTimer: null,
    showTimer: null,
    finishTimer: null,
    tickTimer: null,
    scene: null,
    keypad: null,
    dom: null,
    facts,
    persistFacts,
    credited,
    cardSnapshot: null,
  };

  screen = 'run';
  renderRunScreen();
}

function renderRunScreen(): void {
  const session = runSession;
  if (!session) return;

  const element = makeScreen(`
    <div class="screen run-screen">
      <header class="run-hud">
        <button class="icon-button hud-back" type="button" data-action="exit" aria-label="Выйти в меню">←</button>
        <div class="hud-stat"><span class="hud-label">Высота</span><strong data-hud="height">0</strong></div>
        <div class="hud-stat"><span class="hud-label">Очки</span><strong data-hud="points">0</strong></div>
        <div class="hud-stat"><span class="hud-label">Серия</span><strong data-hud="streak">0</strong></div>
        <div class="hud-stat hud-time"><span class="hud-label">Время</span><strong data-hud="time">0:00</strong></div>
      </header>
      <div class="hud-progress" aria-hidden="true"><span data-hud="progress"></span></div>

      <div class="run-body">
        <section class="run-scene-slot" aria-label="Сцена подъёма"></section>
        <section class="run-play">
          <div class="example-card">
            <div class="example" data-hud="example" aria-live="polite"></div>
            <div class="answer-reveal" data-hud="answer" aria-live="polite" hidden></div>
            <button class="hear-button" type="button" data-action="hear" aria-label="Прослушать пример">🔊</button>
          </div>
          <div class="run-keypad-slot"></div>
        </section>
      </div>
    </div>
  `);

  const scene = createScene();
  scene.setSkin(currentSkin());
  const keypad = createKeypad({
    onDigit: handleDigit,
    onDone: handleDone,
    onBackspace: handleBackspace,
  });

  element.querySelector<HTMLElement>('.run-scene-slot')?.append(scene.element);
  element.querySelector<HTMLElement>('.run-keypad-slot')?.append(keypad.element);

  session.scene = scene;
  session.keypad = keypad;
  const find = (name: string): HTMLElement | null =>
    element.querySelector<HTMLElement>(`[data-hud="${name}"]`);

  const example = find('example');
  const answer = find('answer');
  const height = find('height');
  const points = find('points');
  const streak = find('streak');
  const time = find('time');
  const progress = find('progress');
  if (example && answer && height && points && streak && time && progress) {
    session.dom = { example, answer, height, points, streak, time, progress };
  }

  bindActions(element, {
    exit: exitRun,
    hear: () => {
      const key = runSession?.run.current;
      if (!key) return;
      const { a, b } = parseFactKey(key);
      speakQuestion(a, b);
    },
  });
  setScreen(element);

  updateHud();
  startTicker();
  renderCard();
}

function handleDigit(digit: number): void {
  const session = runSession;
  if (!session || !canInput(session)) return;

  if (session.buffer.length === 0 && digit === 0) {
    tone('tap');
    return;
  }
  if (session.buffer.length >= 2) {
    tone('tap');
    vibrate(8);
    return;
  }

  session.buffer += String(digit);
  session.keypad?.setBuffer(session.buffer);
  tone('tap');
  vibrate(8);

  if (session.buffer.length === 2) {
    session.pendingSubmit = true;
    const value = Number(session.buffer);
    session.autoTimer = window.setTimeout(() => {
      session.autoTimer = null;
      if (runSession !== session || session.ended) return;
      session.pendingSubmit = false;
      submitValue(value);
    }, 90);
  }
}

function handleDone(): void {
  const session = runSession;
  if (!session || !canInput(session)) return;
  if (session.buffer.length === 0) {
    tone('tap');
    return;
  }
  submitValue(Number(session.buffer));
}

function handleBackspace(): void {
  const session = runSession;
  if (!session || session.ended || session.locked || session.ending) return;

  if (session.pendingSubmit) {
    if (session.autoTimer !== null) {
      clearTimeout(session.autoTimer);
      session.autoTimer = null;
    }
    session.pendingSubmit = false;
  }

  if (session.buffer.length === 0) {
    session.keypad?.setBuffer('');
    return;
  }
  session.buffer = session.buffer.slice(0, -1);
  session.keypad?.setBuffer(session.buffer);
  tone('tap');
}

function canInput(session: RunSession): boolean {
  return (
    !session.ended &&
    !session.ending &&
    !session.locked &&
    !session.pendingSubmit &&
    session.run.status === 'active' &&
    session.run.current !== null
  );
}

function submitValue(value: number): void {
  const session = runSession;
  if (!session || session.ended || session.run.status !== 'active') return;
  if (!doc) {
    session.pendingSubmit = false;
    return;
  }

  const key = session.run.current;
  if (!key) {
    session.pendingSubmit = false;
    return;
  }
  const { a, b } = parseFactKey(key);
  const fact = session.facts.find((item) => item.a === a && item.b === b);
  if (!fact) {
    session.pendingSubmit = false;
    return;
  }

  const elapsed = Math.max(0, performance.now() - session.cardStart);
  const now = Date.now();
  const outcome = submitAnswer(session.run, fact, value, elapsed, now);

  session.run = outcome.state;
  const updatedFacts = session.facts.map((item) =>
    item.a === outcome.fact.a && item.b === outcome.fact.b ? outcome.fact : item,
  );
  if (session.persistFacts && doc) {
    doc = replaceFact(doc, outcome.fact);
    session.facts = doc.facts;
    saveProfile(doc);
  } else {
    session.facts = updatedFacts;
  }
  session.buffer = '';
  session.pendingSubmit = false;
  session.keypad?.setBuffer('');
  session.recording.push({ t: outcome.state.elapsedMs, height: outcome.state.height });

  session.scene?.setHeight(outcome.state.height);
  updateHud();

  const result = outcome.result;
  if (result.correct) {
    tone('correct');
    vibrate(18);
    session.scene?.pulse('correct');
  } else {
    tone('wrong');
    vibrate([24, 40, 24]);
    session.scene?.pulse('wrong');
  }

  if (result.showAnswer) revealAnswer();

  if (result.cardClosed) {
    session.locked = false;
    session.pendingSubmit = false;
    hideAnswer();
    if (outcome.state.status === 'finished') {
      scheduleFinish(session, false, 420);
    } else {
      renderCard();
    }
    return;
  }

  if (outcome.state.status === 'finished') {
    scheduleFinish(session, false, result.showAnswer ? CARD_REVEAL_MS + 250 : 450);
    return;
  }

  if (result.showAnswer) {
    const finalStage = outcome.state.correctionStage >= 3;
    if (finalStage) {
      session.locked = false;
      session.cardStart = performance.now();
      session.keypad?.setEnabled(true);
    } else {
      session.locked = true;
      session.keypad?.setEnabled(false);
      session.showTimer = window.setTimeout(() => {
        session.showTimer = null;
        if (runSession !== session || session.ended) return;
        session.locked = false;
        hideAnswer();
        session.cardStart = performance.now();
        session.keypad?.setEnabled(true);
      }, CARD_REVEAL_MS);
    }
  }
}

function renderCard(): void {
  const session = runSession;
  if (!session || !session.dom) return;

  const key = session.run.current;
  if (!key || session.run.status === 'finished') {
    scheduleFinish(session, false, 300);
    return;
  }

  const { a, b } = parseFactKey(key);
  session.cardSnapshot = {
    run: { ...session.run },
    facts: session.facts.map((fact) => ({ ...fact })),
    recordingLength: session.recording.length,
  };

  session.dom.example.innerHTML = `
    <span class="example-number">${a}</span>
    <span class="example-op">×</span>
    <span class="example-number">${b}</span>
    <span class="example-op">=</span>
    <span class="example-question">?</span>
  `;
  session.dom.example.setAttribute('aria-label', `${a} умножить на ${b}`);
  session.dom.example.classList.remove('is-muted');

  hideAnswer();
  session.buffer = '';
  session.pendingSubmit = false;
  session.locked = false;
  session.cardStart = performance.now();
  session.keypad?.setBuffer('');
  session.keypad?.setEnabled(true);
  session.scene?.setHeight(session.run.height);
  updateHud();
}

function revealAnswer(): void {
  const session = runSession;
  if (!session || !session.dom) return;
  const key = session.run.current;
  if (!key) return;

  const { a, b } = parseFactKey(key);
  const c = a * b;
  session.dom.answer.hidden = false;
  session.dom.answer.innerHTML = `
    <span class="answer-equation">${a} × ${b} = <strong>${c}</strong></span>
  `;
  session.dom.example.classList.add('is-muted');
  speakAnswer(a, b, c);
}

function hideAnswer(): void {
  const session = runSession;
  if (!session || !session.dom) return;
  session.dom.answer.hidden = true;
  session.dom.answer.textContent = '';
  session.dom.example.classList.remove('is-muted');
}

function updateHud(): void {
  const session = runSession;
  if (!session || !session.dom) return;
  session.dom.height.textContent = String(session.run.height);
  session.dom.points.textContent = formatScore(session.run.points);
  session.dom.streak.textContent = String(session.run.streak);
  session.dom.progress.style.width = `${(session.run.height / 25) * 100}%`;
}

function startTicker(): void {
  const session = runSession;
  if (!session) return;

  session.tickTimer = window.setInterval(() => {
    if (runSession !== session || session.ended) return;
    const wall = Math.min(RUN_LIMIT_MS, Date.now() - session.run.startedAt);
    if (session.dom) session.dom.time.textContent = formatTime(wall);

    const best = session.run.mode === 'challenge' ? null : doc?.ghost;
    session.scene?.setGhost(best ? ghostHeightAt(best.recording, wall) : null);

    if (
      session.run.status === 'active' &&
      !session.ending &&
      (wall >= RUN_LIMIT_MS || session.run.elapsedMs >= RUN_LIMIT_MS)
    ) {
      scheduleFinish(session, true, 0);
    }
  }, 250);
}

function ghostHeightAt(recording: RunRecord['recording'], time: number): number | null {
  if (recording.length === 0) return null;
  if (time <= recording[0].t) return recording[0].height;

  const last = recording[recording.length - 1];
  if (!last) return null;
  if (time >= last.t) return last.height;

  for (let i = 1; i < recording.length; i += 1) {
    const previous = recording[i - 1];
    const next = recording[i];
    if (!previous || !next) continue;
    if (time <= next.t) {
      const span = next.t - previous.t;
      const ratio = span > 0 ? (time - previous.t) / span : 0;
      return previous.height + (next.height - previous.height) * ratio;
    }
  }
  return last.height;
}

function scheduleFinish(session: RunSession, timedOut: boolean, delay: number): void {
  if (session.ended || session.ending) return;
  session.ending = true;
  if (session.showTimer !== null) {
    clearTimeout(session.showTimer);
    session.showTimer = null;
  }
  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }
  session.finishTimer = window.setTimeout(() => {
    session.finishTimer = null;
    if (runSession !== session) return;
    finishRun(session, timedOut);
  }, delay);
}

function runDuration(record: RunRecord): number {
  const last = record.recording[record.recording.length - 1];
  return last ? last.t : Number.POSITIVE_INFINITY;
}

function isBetterRun(candidate: RunRecord, previous: RunRecord): boolean {
  if (candidate.points !== previous.points) return candidate.points > previous.points;
  const candidateDuration = runDuration(candidate);
  const previousDuration = runDuration(previous);
  if (candidateDuration !== previousDuration) return candidateDuration < previousDuration;
  return candidate.at < previous.at;
}

function finishRun(session: RunSession, timedOut: boolean): void {
  if (session.ended || !doc) return;
  session.ended = true;

  // Истекли 300 с — текущая карточка аннулируется. Возвращаем состояние,
  // снятое в начале карточки: высоту, очки, серию, факты и запись призрака.
  if (timedOut && session.cardSnapshot) {
    const snapshot = session.cardSnapshot;
    session.run = { ...snapshot.run, status: 'finished' };
    session.facts = snapshot.facts.map((fact) => ({ ...fact }));
    if (session.recording.length > snapshot.recordingLength) {
      session.recording.length = snapshot.recordingLength;
    }
    if (session.persistFacts) {
      doc.facts = session.facts;
      saveProfile(doc);
    }
    updateHud();
    session.scene?.setHeight(session.run.height);
    session.cardSnapshot = null;
  }

  const runState = session.run;
  runState.status = 'finished';

  const acc = accuracy(runState.correctFirst, runState.firstAttempts);
  const bonus = accuracyBonus(runState.firstAttempts, acc);
  const total = runState.points + bonus;
  const at = Date.now();

  const wall = timedOut
    ? RUN_LIMIT_MS
    : Math.min(RUN_LIMIT_MS, Math.max(0, at - runState.startedAt));
  const recording = session.recording.slice();
  const lastPoint = recording[recording.length - 1];
  if (!lastPoint || lastPoint.t < wall) {
    recording.push({ t: wall, height: runState.height });
  }

  const record: RunRecord = {
    points: total,
    height: runState.height,
    accuracy: acc,
    at,
    recording,
  };

  const isChallenge = runState.mode === 'challenge';
  const counted = !isChallenge || session.credited;
  let newBest = false;
  let bestRun = doc.bestRun;

  if (counted) {
    const previousBest = doc.bestRun;
    newBest = !previousBest || isBetterRun(record, previousBest);
    if (newBest) {
      doc.bestRun = record;
      doc.ghost = record;
    }
    bestRun = doc.bestRun;

    doc.recentRuns = [record, ...doc.recentRuns].slice(0, 50);

    doc.tasks = expireTasks(doc.tasks, at);
    const advanced = advanceTasks(doc.tasks, doc.facts, {
      points: total,
      accuracy: acc,
      at,
    });
    doc.tasks = advanced.tasks;
    if (advanced.coupons.length > 0) {
      doc.coupons = [...doc.coupons, ...advanced.coupons];
    }

    if (isChallenge) {
      doc.challenges[utcDate(runState.startedAt)] = {
        seed: session.seed,
        points: total,
        height: runState.height,
        accuracy: acc,
        at,
      };
    }

    saveProfile(doc);
    void flushProfiles();
  }

  if (session.dom) session.dom.time.textContent = formatTime(wall);
  session.keypad?.setEnabled(false);
  tone('win');
  vibrate([30, 50, 30, 50, 60]);

  lastResult = {
    record,
    bestRun,
    newBest,
    timedOut,
    mode: runState.mode,
    uncredited: !counted,
  };

  disposeSession(session);
  runSession = null;
  stopSpeech();
  screen = 'result';
  renderResult();
}

function disposeSession(session: RunSession): void {
  if (session.tickTimer !== null) clearInterval(session.tickTimer);
  if (session.showTimer !== null) clearTimeout(session.showTimer);
  if (session.autoTimer !== null) clearTimeout(session.autoTimer);
  if (session.finishTimer !== null) clearTimeout(session.finishTimer);
  session.tickTimer = null;
  session.showTimer = null;
  session.autoTimer = null;
  session.finishTimer = null;
  session.keypad?.destroy();
  session.scene?.destroy();
  session.keypad = null;
  session.scene = null;
  session.dom = null;
}

function cleanupRun(): void {
  if (!runSession) return;
  disposeSession(runSession);
  runSession = null;
  stopSpeech();
}

function exitRun(): void {
  cleanupRun();
  openMenu();
}

/* ------------------------------------------------------------------ */
/* Result                                                              */
/* ------------------------------------------------------------------ */

function renderResult(): void {
  if (!lastResult) {
    openMenu();
    return;
  }

  const { record, bestRun, newBest, timedOut, mode, uncredited } = lastResult;
  const accPercent = Math.round(record.accuracy * 100);
  const bestPoints = bestRun ? bestRun.points : record.points;
  const confetti = Array.from({ length: 14 }, (_, index) => `<span style="--i:${index}"></span>`).join('');
  const isChallenge = mode === 'challenge';
  const caption = isChallenge ? 'Челлендж дня' : 'Высота забега';
  const challengeNote = isChallenge
    ? uncredited
      ? '<div class="result-timeout">Вне зачёта — результат не сохранён</div>'
      : '<div class="result-record">Результат дня сохранён</div>'
    : '';

  const element = makeScreen(`
    <div class="screen result-screen">
      <div class="result-confetti" aria-hidden="true">${confetti}</div>

      <div class="result-hero">
        <span class="result-caption">${caption}</span>
        <div class="result-height">
          <strong>${record.height}</strong>
          <span>/ 25</span>
        </div>
        ${newBest ? '<div class="result-record">🎉 Новый рекорд!</div>' : ''}
        ${challengeNote}
        ${timedOut ? '<div class="result-timeout">Забег завершён по времени</div>' : ''}
      </div>

      <div class="result-stats">
        <div class="result-stat">
          <span class="result-stat-label">Очки</span>
          <strong>${formatScore(record.points)}</strong>
        </div>
        <div class="result-stat">
          <span class="result-stat-label">Точность</span>
          <strong>${accPercent}%</strong>
        </div>
      </div>

      <div class="result-best">
        <span aria-hidden="true">🏆</span>
        <span>Лучший результат: <strong>${formatScore(bestPoints)}</strong> очков</span>
      </div>

      <div class="result-actions">
        <button class="btn btn-primary btn-large" type="button" data-action="again">Ещё</button>
        <button class="btn btn-large" type="button" data-action="menu">В меню</button>
      </div>
    </div>
  `);

  bindActions(element, {
    again: isChallenge ? startChallenge : startRun,
    menu: openMenu,
  });

  setScreen(element);
}

/* ------------------------------------------------------------------ */
/* Training                                                            */
/* ------------------------------------------------------------------ */

function openTrainingSetup(): void {
  cleanupRun();
  cleanupTraining();
  stopSpeech();
  screen = 'training';
  renderTrainingSetup();
}

function renderTrainingSetup(): void {
  if (!doc) return;
  const config = trainingConfig;

  const tableChips = Array.from({ length: 8 }, (_, index) => index + 2)
    .map((table) => {
      const selected = config.tables.includes(table);
      return `<button class="choice-chip${selected ? ' is-selected' : ''}" type="button"
          data-training-table="${table}" aria-pressed="${selected}">×${table}</button>`;
    })
    .join('');

  const orderChips = ([['asc', 'По возрастанию'], ['mixed', 'Вперемешку']] as const)
    .map(
      ([value, label]) => `<button class="choice-chip${config.order === value ? ' is-selected' : ''}" type="button"
          data-training-order="${value}" aria-pressed="${config.order === value}">${label}</button>`,
    )
    .join('');

  const lengthChips = ([10, 20, 40] as const)
    .map(
      (length) => `<button class="choice-chip${config.length === length ? ' is-selected' : ''}" type="button"
          data-training-length="${length}" aria-pressed="${config.length === length}">${length}</button>`,
    )
    .join('');

  const autoChips = ([
    [0, 'Выкл'],
    [5000, 'Через 5 с'],
  ] as const)
    .map(
      ([value, label]) => `<button class="choice-chip${config.autoMs === value ? ' is-selected' : ''}" type="button"
          data-training-auto="${value}" aria-pressed="${config.autoMs === value}">${label}</button>`,
    )
    .join('');

  const element = makeScreen(`
    <div class="screen training-screen setup-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
        <span class="screen-head-title">Тренировка</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>

      <div class="setup-block">
        <span class="setup-title">Таблицы</span>
        <div class="chip-row">${tableChips}</div>
      </div>

      <div class="setup-block">
        <span class="setup-title">Порядок</span>
        <div class="chip-row">${orderChips}</div>
      </div>

      <div class="setup-block">
        <span class="setup-title">Длина</span>
        <div class="chip-row">${lengthChips}</div>
      </div>

      <div class="settings-list">
        <label class="setting-row">
          <span class="setting-text">
            <span class="setting-title">Подсказка</span>
            <span class="setting-sub">Кнопка покажет сетку точек, K не изменится</span>
          </span>
          <input class="switch-input" type="checkbox" data-training-hint ${config.hint ? 'checked' : ''}>
          <span class="switch-track" aria-hidden="true"><span></span></span>
        </label>
        <label class="setting-row">
          <span class="setting-text">
            <span class="setting-title">Повторяшка</span>
            <span class="setting-sub">Ошибочные примеры — ещё раз в конце</span>
          </span>
          <input class="switch-input" type="checkbox" data-training-repeat ${config.repeatMistakes ? 'checked' : ''}>
          <span class="switch-track" aria-hidden="true"><span></span></span>
        </label>
      </div>

      <div class="setup-block">
        <span class="setup-title">Автоответ</span>
        <div class="chip-row">${autoChips}</div>
      </div>

      <button class="btn btn-primary btn-large setup-start" type="button" data-action="start">Начать</button>
    </div>
  `);

  bindActions(element, {
    back: openMenu,
    start: () => startTraining(trainingConfig),
  });

  element.querySelectorAll<HTMLElement>('[data-training-table]').forEach((button) => {
    button.addEventListener('click', () => {
      const table = Number(button.dataset.trainingTable);
      if (!Number.isFinite(table)) return;
      const has = trainingConfig.tables.includes(table);
      const next = has
        ? trainingConfig.tables.filter((value) => value !== table)
        : [...trainingConfig.tables, table].sort((a, b) => a - b);
      if (next.length === 0) return;
      trainingConfig = { ...trainingConfig, tables: next };
      renderTrainingSetup();
    });
  });

  element.querySelectorAll<HTMLElement>('[data-training-order]').forEach((button) => {
    button.addEventListener('click', () => {
      const order = button.dataset.trainingOrder;
      if (order !== 'asc' && order !== 'mixed') return;
      trainingConfig = { ...trainingConfig, order };
      renderTrainingSetup();
    });
  });

  element.querySelectorAll<HTMLElement>('[data-training-length]').forEach((button) => {
    button.addEventListener('click', () => {
      const length = Number(button.dataset.trainingLength);
      if (length !== 10 && length !== 20 && length !== 40) return;
      trainingConfig = { ...trainingConfig, length };
      renderTrainingSetup();
    });
  });

  element.querySelectorAll<HTMLElement>('[data-training-auto]').forEach((button) => {
    button.addEventListener('click', () => {
      const autoMs = Number(button.dataset.trainingAuto);
      if (autoMs !== 0 && autoMs !== 5000) return;
      trainingConfig = { ...trainingConfig, autoMs };
      renderTrainingSetup();
    });
  });

  element.querySelector<HTMLInputElement>('[data-training-hint]')?.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    trainingConfig = { ...trainingConfig, hint: input.checked };
  });
  element.querySelector<HTMLInputElement>('[data-training-repeat]')?.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    trainingConfig = { ...trainingConfig, repeatMistakes: input.checked };
  });

  setScreen(element);
}

function startTraining(config: TrainingConfig): void {
  if (!doc) return;
  cleanupRun();
  cleanupTraining();
  stopSpeech();

  const prepared: TrainingConfig = {
    ...config,
    tables: [...config.tables].sort((a, b) => a - b),
  };
  const queue = makeTrainingQueue(
    doc.facts,
    prepared.tables,
    prepared.length,
    prepared.order,
    Date.now() >>> 0,
  );
  if (queue.length === 0) return;

  lastTrainingConfig = prepared;
  trainingSession = {
    config: prepared,
    queue,
    index: 0,
    inReview: false,
    mistakes: [],
    solved: 0,
    total: prepared.length,
    buffer: '',
    pendingSubmit: false,
    locked: false,
    ended: false,
    correction: false,
    hintUsed: false,
    currentKey: queue[0] ?? null,
    cardStart: performance.now(),
    autoTimer: null,
    showTimer: null,
    keypad: null,
    dom: null,
  };

  screen = 'training';
  renderTrainingScreen();
}

function renderTrainingScreen(): void {
  const session = trainingSession;
  if (!session) return;

  const hintButton = session.config.hint
    ? '<div class="training-hint-row"><button class="btn training-hint" type="button" data-action="hint" aria-label="Подсказка: сетка точек">Подсказка</button></div>'
    : '';

  const element = makeScreen(`
    <div class="screen training-screen">
      <header class="training-top">
        <button class="icon-button training-stop" type="button" data-action="stop" aria-label="Остановить тренировку">Стоп</button>
        <div class="training-progress-wrap">
          <span class="training-progress" data-hud="progress">0/${session.total}</span>
          <span class="training-phase" data-hud="phase"></span>
        </div>
      </header>
      <div class="hud-progress" aria-hidden="true"><span data-hud="bar"></span></div>

      <div class="training-body">
        <div class="example-card">
          <div class="example" data-hud="example" aria-live="polite"></div>
          <div class="answer-reveal" data-hud="answer" aria-live="polite" hidden></div>
          <button class="hear-button" type="button" data-action="hear" aria-label="Прослушать пример">🔊</button>
        </div>
        ${hintButton}
        <div class="run-keypad-slot"></div>
      </div>
    </div>
  `);

  const keypad = createKeypad({
    onDigit: handleTrainingDigit,
    onDone: handleTrainingDone,
    onBackspace: handleTrainingBackspace,
  });
  element.querySelector<HTMLElement>('.run-keypad-slot')?.append(keypad.element);

  const find = (name: string): HTMLElement | null =>
    element.querySelector<HTMLElement>(`[data-hud="${name}"]`);
  const example = find('example');
  const answer = find('answer');
  const progress = find('progress');
  const phase = find('phase');
  const bar = find('bar');

  session.keypad = keypad;
  if (example && answer && progress && phase && bar) {
    session.dom = {
      example,
      answer,
      progress,
      phase,
      bar,
      hint: element.querySelector<HTMLButtonElement>('[data-action="hint"]'),
    };
  }

  bindActions(element, {
    stop: requestStopTraining,
    hint: useTrainingHint,
    hear: () => {
      const key = trainingSession?.currentKey;
      if (!key) return;
      const { a, b } = parseFactKey(key);
      speakQuestion(a, b);
    },
  });

  setScreen(element);
  updateTrainingHud();
  renderTrainingCard();
}

function updateTrainingHud(): void {
  const session = trainingSession;
  if (!session || !session.dom) return;
  if (session.inReview) {
    session.dom.progress.textContent = `${Math.min(session.index + 1, session.queue.length)}/${session.queue.length}`;
    session.dom.phase.textContent = 'Повторяшка';
  } else {
    session.dom.progress.textContent = `${Math.min(session.solved, session.total)}/${session.total}`;
    session.dom.phase.textContent = '';
  }
  const percent = session.total > 0 ? (session.solved / session.total) * 100 : 0;
  session.dom.bar.style.width = `${Math.min(100, percent)}%`;
}

function renderTrainingCard(): void {
  const session = trainingSession;
  if (!session || !session.dom) return;

  const key = session.queue[session.index];
  if (!key) {
    finishTraining();
    return;
  }

  session.currentKey = key;
  const { a, b } = parseFactKey(key);
  session.dom.example.innerHTML = `
    <span class="example-number">${a}</span>
    <span class="example-op">×</span>
    <span class="example-number">${b}</span>
    <span class="example-op">=</span>
    <span class="example-question">?</span>
  `;
  session.dom.example.setAttribute('aria-label', `${a} умножить на ${b}`);
  session.dom.example.classList.remove('is-muted');

  hideTrainingAnswer();
  session.buffer = '';
  session.pendingSubmit = false;
  session.locked = false;
  session.correction = false;
  session.hintUsed = false;
  session.cardStart = performance.now();
  session.keypad?.setBuffer('');
  session.keypad?.setEnabled(true);
  if (session.dom.hint) session.dom.hint.disabled = false;

  updateTrainingHud();
  scheduleTrainingAuto();
}

function hideTrainingAnswer(): void {
  const session = trainingSession;
  if (!session || !session.dom) return;
  session.dom.answer.hidden = true;
  session.dom.answer.textContent = '';
  session.dom.answer.removeAttribute('aria-label');
  session.dom.example.classList.remove('is-muted');
}

function revealTrainingAnswer(): void {
  const session = trainingSession;
  if (!session || !session.dom) return;
  const key = session.currentKey;
  if (!key) return;
  const { a, b } = parseFactKey(key);
  const c = a * b;
  session.dom.answer.hidden = false;
  session.dom.answer.innerHTML = `<span class="answer-equation">${a} × ${b} = <strong>${c}</strong></span>`;
  session.dom.example.classList.add('is-muted');
  speakAnswer(a, b, c);
}

function scheduleTrainingAuto(): void {
  const session = trainingSession;
  if (!session) return;
  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }
  if (session.config.autoMs <= 0) return;
  session.autoTimer = window.setTimeout(() => {
    session.autoTimer = null;
    if (trainingSession !== session || session.ended || session.locked) return;
    if (session.buffer.length > 0 || session.pendingSubmit) return;
    trainingAutoReveal();
  }, session.config.autoMs);
}

function trainingAutoReveal(): void {
  const session = trainingSession;
  if (!session || !doc || !session.currentKey) return;
  const key = session.currentKey;
  const { a, b } = parseFactKey(key);
  const fact = doc.facts.find((item) => item.a === a && item.b === b);
  if (!fact) return;

  doc = replaceFact(doc, applyAnswer(fact, {
    correct: false,
    source: 'auto',
    elapsedMs: 0,
    at: Date.now(),
  }));
  saveProfile(doc);

  if (!session.inReview) session.mistakes.push(key);
  session.locked = true;
  session.keypad?.setEnabled(false);
  revealTrainingAnswer();

  session.showTimer = window.setTimeout(() => {
    session.showTimer = null;
    if (trainingSession !== session || session.ended) return;
    hideTrainingAnswer();
    if (!session.inReview) session.solved += 1;
    advanceTraining();
  }, CARD_REVEAL_MS);
}

function useTrainingHint(): void {
  const session = trainingSession;
  if (!session || !doc || !session.currentKey) return;
  if (!session.config.hint || session.hintUsed || session.ended || session.locked) return;
  if (session.showTimer !== null) {
    clearTimeout(session.showTimer);
    session.showTimer = null;
  }
  session.hintUsed = true;
  if (session.dom?.hint) session.dom.hint.disabled = true;
  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }

  const { a, b } = parseFactKey(session.currentKey);
  if (!session.dom) return;

  // Подсказка показывает сетку точек a×b, но не сам ответ и не трогает K.
  // K учитывается только по ответу (source: 'hint'), а не по нажатию кнопки.
  session.dom.answer.hidden = false;
  session.dom.answer.innerHTML = dotGridHtml(a, b);
  session.dom.answer.setAttribute('aria-label', `Подсказка: ${a} рядов по ${b} точек`);
}

function handleTrainingDigit(digit: number): void {
  const session = trainingSession;
  if (!session || !canTrainingInput(session)) return;

  if (session.buffer.length === 0 && digit === 0) {
    tone('tap');
    return;
  }
  if (session.buffer.length >= 2) {
    tone('tap');
    vibrate(8);
    return;
  }

  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }

  session.buffer += String(digit);
  session.keypad?.setBuffer(session.buffer);
  tone('tap');
  vibrate(8);

  if (session.buffer.length === 2) {
    session.pendingSubmit = true;
    const value = Number(session.buffer);
    session.autoTimer = window.setTimeout(() => {
      session.autoTimer = null;
      if (trainingSession !== session || session.ended) return;
      session.pendingSubmit = false;
      submitTrainingValue(value);
    }, 90);
  }
}

function handleTrainingDone(): void {
  const session = trainingSession;
  if (!session || !canTrainingInput(session)) return;
  if (session.buffer.length === 0) {
    tone('tap');
    return;
  }
  submitTrainingValue(Number(session.buffer));
}

function handleTrainingBackspace(): void {
  const session = trainingSession;
  if (!session || session.ended || session.locked) return;

  if (session.pendingSubmit) {
    if (session.autoTimer !== null) {
      clearTimeout(session.autoTimer);
      session.autoTimer = null;
    }
    session.pendingSubmit = false;
  }

  if (session.buffer.length === 0) {
    session.keypad?.setBuffer('');
    return;
  }
  session.buffer = session.buffer.slice(0, -1);
  session.keypad?.setBuffer(session.buffer);
  tone('tap');
}

function canTrainingInput(session: TrainingSession): boolean {
  return (
    !session.ended &&
    !session.locked &&
    !session.pendingSubmit &&
    session.currentKey !== null
  );
}

function submitTrainingValue(value: number): void {
  const session = trainingSession;
  if (!session || session.ended || !doc || !session.currentKey) return;

  const key = session.currentKey;
  const { a, b } = parseFactKey(key);
  const fact = doc.facts.find((item) => item.a === a && item.b === b);
  if (!fact) return;

  const correct = value === a * b;
  const source = session.correction ? 'correction' : session.hintUsed ? 'hint' : 'first';
  const elapsed = Math.max(0, performance.now() - session.cardStart);

  doc = replaceFact(doc, applyAnswer(fact, {
    correct,
    source,
    elapsedMs: elapsed,
    at: Date.now(),
  }));
  saveProfile(doc);

  session.buffer = '';
  session.pendingSubmit = false;
  session.keypad?.setBuffer('');
  if (session.autoTimer !== null) {
    clearTimeout(session.autoTimer);
    session.autoTimer = null;
  }
  if (session.showTimer !== null) {
    clearTimeout(session.showTimer);
    session.showTimer = null;
  }

  if (correct) {
    tone('correct');
    vibrate(18);
    if (!session.inReview) session.solved += 1;
    advanceTraining();
    return;
  }

  tone('wrong');
  vibrate([24, 40, 24]);
  if (!session.correction) session.mistakes.push(key);
  session.correction = true;
  session.cardStart = performance.now();
  session.keypad?.setEnabled(true);
  revealTrainingAnswer();
}

function advanceTraining(): void {
  const session = trainingSession;
  if (!session) return;

  session.correction = false;
  session.hintUsed = false;
  session.index += 1;
  hideTrainingAnswer();

  if (session.index >= session.queue.length) {
    if (!session.inReview && session.config.repeatMistakes && session.mistakes.length > 0) {
      session.inReview = true;
      session.queue = Array.from(new Set(session.mistakes));
      session.mistakes = [];
      session.index = 0;
      renderTrainingCard();
      return;
    }
    finishTraining();
    return;
  }

  renderTrainingCard();
}

function requestStopTraining(): void {
  if (!trainingSession) {
    openMenu();
    return;
  }
  openConfirmDialog({
    title: 'Остановить тренировку?',
    text: 'Изменения знаний сохранятся, но очередь примеров будет сброшена.',
    confirmLabel: 'Стоп',
    cancelLabel: 'Продолжить',
    danger: true,
    onConfirm: () => {
      cleanupTraining();
      refreshFactTasks();
      openMenu();
    },
  });
}

function refreshFactTasks(): void {
  if (!doc) return;
  const now = Date.now();
  doc.tasks = expireTasks(doc.tasks, now);
  const advanced = advanceTasks(doc.tasks, doc.facts, {
    points: 0,
    accuracy: 0,
    at: now,
  });
  doc.tasks = advanced.tasks;
  if (advanced.coupons.length > 0) {
    doc.coupons = [...doc.coupons, ...advanced.coupons];
  }
  saveProfile(doc);
}

function finishTraining(): void {
  const session = trainingSession;
  if (!session) return;
  session.ended = true;
  const solved = session.solved;
  session.keypad?.setEnabled(false);
  disposeTraining(session);
  trainingSession = null;
  stopSpeech();
  refreshFactTasks();

  screen = 'trainingDone';
  renderTrainingDone(solved);
}

function disposeTraining(session: TrainingSession): void {
  if (session.autoTimer !== null) clearTimeout(session.autoTimer);
  if (session.showTimer !== null) clearTimeout(session.showTimer);
  session.autoTimer = null;
  session.showTimer = null;
  session.keypad?.destroy();
  session.keypad = null;
  session.dom = null;
}

function cleanupTraining(): void {
  if (!trainingSession) return;
  disposeTraining(trainingSession);
  trainingSession = null;
  stopSpeech();
}

function renderTrainingDone(solved: number): void {
  const element = makeScreen(`
    <div class="screen soon-screen training-done-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="menu" aria-label="В меню">←</button>
        <span class="screen-head-title">Тренировка</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>
      <div class="soon-body">
        <div class="soon-mascot"></div>
        <span class="soon-badge">Готово</span>
        <h1>Тренировка завершена</h1>
        <p>Пройдено примеров: <strong>${solved}</strong>. Ошибочные факты остались в истории профиля.</p>
        <div class="training-done-actions">
          <button class="btn btn-primary" type="button" data-action="again">Ещё</button>
          <button class="btn" type="button" data-action="menu">В меню</button>
        </div>
      </div>
    </div>
  `);

  mascotInto(element, '.soon-mascot', 'large');
  bindActions(element, {
    menu: openMenu,
    again: () => {
      if (lastTrainingConfig) startTraining(lastTrainingConfig);
      else openTrainingSetup();
    },
  });
  setScreen(element);
}

/* ------------------------------------------------------------------ */
/* Map                                                                 */
/* ------------------------------------------------------------------ */

function openMap(): void {
  cleanupRun();
  cleanupTraining();
  stopSpeech();
  screen = 'map';
  renderMap();
}

function renderMap(): void {
  if (!doc) return;
  const rows = tableProgress(doc.facts);
  const bestRow = rows.reduce((best, row) => (row.avgK > best.avgK ? row : best), rows[0]);

  const cardsHtml = rows
    .map((row) => {
      const stars = Array.from({ length: 3 }, (_, index) =>
        `<span class="map-star${index < row.stars ? '' : ' is-empty'}" aria-hidden="true">★</span>`,
      ).join('');
      const isBest = bestRow && row.table === bestRow.table && row.stars > 0;
      return `<button class="map-card${isBest ? ' is-best' : ''}" type="button" data-map-table="${row.table}">
          <span class="map-card-top">
            <span class="map-table">×${row.table}</span>
            <span class="map-stars" aria-hidden="true">${stars}</span>
          </span>
          <span class="map-k">K ${Math.round(row.avgK * 100)}%</span>
          <span class="map-caption">${isBest ? 'Лучший склон' : 'Тренировать'}</span>
        </button>`;
    })
    .join('');

  const element = makeScreen(`
    <div class="screen map-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
        <span class="screen-head-title">Карта склонов</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>

      <p class="map-note">Восемь склонов — восемь таблиц. Звёзды дают за средний K: 0,5 · 0,7 · 0,85.</p>
      <div class="map-grid">${cardsHtml}</div>
    </div>
  `);

  bindActions(element, { back: openMenu });
  element.querySelectorAll<HTMLElement>('[data-map-table]').forEach((button) => {
    button.addEventListener('click', () => {
      const table = Number(button.dataset.mapTable);
      if (!Number.isFinite(table)) return;
      startTraining({
        ...DEFAULT_TRAINING,
        tables: [table],
        order: 'mixed',
        length: 10,
      });
    });
  });

  setScreen(element);
}

/* ------------------------------------------------------------------ */
/* Tasks                                                               */
/* ------------------------------------------------------------------ */

const TASK_KIND_TITLES: Record<TaskKind, string> = {
  table_mastery: 'Таблица на отлично',
  accuracy_runs: 'Точные забеги',
  weekly_points: 'Очки за неделю',
};

function defaultTarget(kind: TaskKind): number {
  if (kind === 'table_mastery') return 0.7;
  if (kind === 'accuracy_runs') return 70;
  return 2000;
}

function targetOptions(kind: TaskKind): number[] {
  if (kind === 'table_mastery') return [0.5, 0.7, 0.85];
  if (kind === 'accuracy_runs') return [60, 70, 80];
  return [1000, 2000, 4000];
}

function formatTarget(kind: TaskKind, target: number): string {
  if (kind === 'table_mastery') return `${Math.round(target * 100)}%`;
  if (kind === 'accuracy_runs') return `${Math.round(target)}%`;
  return `${Math.round(target)} очков`;
}

function taskTitle(task: Task): string {
  const title = TASK_KIND_TITLES[task.kind];
  if (task.kind === 'table_mastery') {
    return `${title} ×${task.params.table ?? ''}`.trim();
  }
  return title;
}

function taskSubtitle(task: Task): string {
  const target = task.params.target ?? 0;
  if (task.kind === 'table_mastery') {
    return `Средний K таблицы не ниже ${formatTarget(task.kind, target)}`;
  }
  if (task.kind === 'accuracy_runs') {
    return `3 забега с точностью не ниже ${formatTarget(task.kind, target)}`;
  }
  return `Набрать ${formatTarget(task.kind, target)} до конца недели`;
}

function formatExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return '';
  try {
    return `до ${new Date(expiresAt).toLocaleDateString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
    })}`;
  } catch {
    return '';
  }
}

function couponForTask(task: Task): Coupon | null {
  if (!doc) return null;
  return doc.coupons.find((coupon) => coupon.taskId === task.id) ?? null;
}

function openTasks(): void {
  if (!doc) return;
  cleanupRun();
  cleanupTraining();
  stopSpeech();
  doc.tasks = expireTasks(doc.tasks, Date.now());
  saveProfile(doc);
  screen = 'tasks';
  renderTasks();
}

function renderTasks(): void {
  if (!doc) return;
  const active = doc.tasks.filter((task) => task.status === 'active');
  const done = doc.tasks.filter((task) => task.status === 'done');
  const archived = doc.tasks.filter((task) => task.status === 'archived');
  const canCreate = activeTaskCount(doc.tasks) < MAX_ACTIVE_TASKS;

  const draft = taskDraft;
  const options = targetOptions(draft.kind)
    .map(
      (value) => `<button class="choice-chip${value === draft.target ? ' is-selected' : ''}" type="button"
          data-task-target="${value}" aria-pressed="${value === draft.target}">${formatTarget(draft.kind, value)}</button>`,
    )
    .join('');

  const kindButtons = (Object.keys(TASK_KIND_TITLES) as TaskKind[])
    .map(
      (kind) => `<button class="choice-chip${kind === draft.kind ? ' is-selected' : ''}" type="button"
          data-task-kind="${kind}" aria-pressed="${kind === draft.kind}">${TASK_KIND_TITLES[kind]}</button>`,
    )
    .join('');

  const tableButtons =
    draft.kind === 'table_mastery'
      ? `<div class="chip-row">${Array.from({ length: 8 }, (_, index) => index + 2)
          .map(
            (table) => `<button class="choice-chip${table === draft.table ? ' is-selected' : ''}" type="button"
                data-task-table="${table}" aria-pressed="${table === draft.table}">×${table}</button>`,
          )
          .join('')}</div>`
      : '';

  const createHtml = canCreate
    ? `<section class="task-create">
         <span class="setup-title">Новое задание</span>
         <div class="chip-row">${kindButtons}</div>
         ${tableButtons}
         <div class="chip-row">${options}</div>
         <button class="btn btn-primary" type="button" data-action="create-task">Создать задание</button>
       </section>`
    : `<p class="tasks-limit">Активных заданий уже ${MAX_ACTIVE_TASKS}. Дождитесь выполнения или архива.</p>`;

  const element = makeScreen(`
    <div class="screen tasks-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
        <span class="screen-head-title">Задания и награды</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>

      <p class="task-parent-note">Раздел для взрослых. Награду подтверждает родитель.</p>

      ${createHtml}

      ${renderTaskGroup('Активные', active)}
      ${renderTaskGroup('Выполненные', done)}
      ${renderTaskGroup('Архив', archived)}
    </div>
  `);

  bindActions(element, {
    back: openMenu,
    'create-task': createTaskFromDraft,
  });

  element.querySelectorAll<HTMLElement>('[data-task-kind]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.taskKind;
      if (kind !== 'table_mastery' && kind !== 'accuracy_runs' && kind !== 'weekly_points') return;
      taskDraft = { ...taskDraft, kind, target: defaultTarget(kind) };
      renderTasks();
    });
  });
  element.querySelectorAll<HTMLElement>('[data-task-target]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = Number(button.dataset.taskTarget);
      if (!Number.isFinite(target)) return;
      taskDraft = { ...taskDraft, target };
      renderTasks();
    });
  });
  element.querySelectorAll<HTMLElement>('[data-task-table]').forEach((button) => {
    button.addEventListener('click', () => {
      const table = Number(button.dataset.taskTable);
      if (!Number.isFinite(table)) return;
      taskDraft = { ...taskDraft, table };
      renderTasks();
    });
  });
  element.querySelectorAll<HTMLElement>('[data-coupon-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const couponId = button.dataset.couponId;
      const action = button.dataset.couponAction;
      if (!couponId || !action || !doc) return;
      if (action === 'confirm') {
        openRewardDialog(couponId);
        return;
      }
      if (action === 'redeem') {
        const coupon = doc.coupons.find((item) => item.id === couponId);
        if (!coupon) return;
        const next = redeemCoupon(coupon, Date.now());
        doc.coupons = doc.coupons.map((item) => (item.id === next.id ? next : item));
        saveProfile(doc);
        void flushProfiles();
        renderTasks();
      }
    });
  });

  setScreen(element);
}

function renderTaskGroup(title: string, tasks: Task[]): string {
  if (tasks.length === 0) return '';
  const cards = tasks.map((task) => renderTaskCard(task)).join('');
  return `<section class="task-group">
      <h2 class="task-group-title">${escapeHtml(title)}</h2>
      ${cards}
    </section>`;
}

function renderTaskCard(task: Task): string {
  const coupon = couponForTask(task);
  const percent = Math.round(task.progress * 100);
  const expiry = formatExpiry(task.expiresAt);
  const statusLabel =
    task.status === 'active' ? 'В работе' : task.status === 'done' ? 'Выполнено' : 'Архив';

  let couponHtml = '';
  if (coupon) {
    const code = `<span class="coupon-code">${escapeHtml(coupon.code)}</span>`;
    if (coupon.status === 'issued') {
      couponHtml = `<div class="coupon-box">
          <span class="coupon-label">Код: ${code}</span>
          <button class="btn btn-primary btn-small" type="button"
            data-coupon-action="confirm" data-coupon-id="${escapeHtml(coupon.id)}">Подтвердить награду</button>
        </div>`;
    } else if (coupon.status === 'confirmed') {
      couponHtml = `<div class="coupon-box is-confirmed">
          <span class="coupon-label">Награда: <strong>${escapeHtml(coupon.rewardText)}</strong></span>
          <span class="coupon-label">Код: ${code}</span>
          <button class="btn btn-small" type="button"
            data-coupon-action="redeem" data-coupon-id="${escapeHtml(coupon.id)}">Использовано</button>
        </div>`;
    } else {
      couponHtml = `<div class="coupon-box is-redeemed">
          <span>Награда использована · ${code}</span>
        </div>`;
    }
  }

  return `<article class="task-card task-card-${task.status}">
      <div class="task-head">
        <strong class="task-title">${escapeHtml(taskTitle(task))}</strong>
        <span class="task-status">${statusLabel}</span>
      </div>
      <p class="task-sub">${escapeHtml(taskSubtitle(task))}</p>
      <div class="task-progress" aria-hidden="true"><span style="width:${percent}%"></span></div>
      <div class="task-foot">
        <span>${percent}%</span>
        ${expiry ? `<span class="task-expiry">${escapeHtml(expiry)}</span>` : ''}
      </div>
      ${couponHtml}
    </article>`;
}

function createTaskFromDraft(): void {
  if (!doc) return;
  if (activeTaskCount(doc.tasks) >= MAX_ACTIVE_TASKS) return;

  const now = Date.now();
  let params: Record<string, number>;
  if (taskDraft.kind === 'table_mastery') {
    params = { table: taskDraft.table, target: taskDraft.target, days: 14 };
  } else if (taskDraft.kind === 'accuracy_runs') {
    params = { target: taskDraft.target, days: 7 };
  } else {
    params = { target: taskDraft.target };
  }

  let task = createTask(taskDraft.kind, params, now);
  if (taskDraft.kind === 'weekly_points') {
    task = { ...task, expiresAt: endOfWeekUtc(now) };
  }

  doc.tasks = [...doc.tasks, task];
  saveProfile(doc);
  void flushProfiles();
  renderTasks();
}

/* ------------------------------------------------------------------ */
/* Parent report                                                       */
/* ------------------------------------------------------------------ */

function openReport(): void {
  if (!doc) return;
  cleanupRun();
  cleanupTraining();
  stopSpeech();
  doc.tasks = expireTasks(doc.tasks, Date.now());
  saveProfile(doc);
  screen = 'report';
  renderReport();
}

function renderReport(): void {
  if (!doc) return;
  const facts = doc.facts;
  const tables = tableProgress(facts);
  const weak = weakFacts(facts, 5);
  const totals = factTotals(facts);
  const accuracyLast10 = recentAccuracy(doc.recentRuns, 10);
  const overallK = overallAverageK(facts);
  const activeTasks = doc.tasks.filter((task) => task.status === 'active');

  const tableRows = tables
    .map(
      (row) => `<div class="report-table-row">
          <span class="report-table-label">×${row.table}</span>
          <span class="report-bar"><span style="width:${Math.round(row.avgK * 100)}%"></span></span>
          <span class="report-table-value">${Math.round(row.avgK * 100)}%</span>
        </div>`,
    )
    .join('');

  const weakRows = weak.length > 0
    ? weak
        .map(
          (fact) => `<div class="weak-row">
              <span class="weak-example">${fact.a} × ${fact.b} = ${fact.a * fact.b}</span>
              <span class="weak-value">K ${Math.round(fact.k * 100)}%</span>
              <span class="weak-value">${fact.medianTimeMs > 0 ? `${(fact.medianTimeMs / 1000).toFixed(1)} с` : '—'}</span>
            </div>`,
        )
        .join('')
    : '<p class="report-empty">Пока нет данных. Сыграйте первый забег.</p>';

  const tasksHtml = activeTasks.length > 0
    ? activeTasks
        .map(
          (task) => `<div class="report-task-row">
              <span class="report-task-title">${escapeHtml(taskTitle(task))}</span>
              <span class="report-bar"><span style="width:${Math.round(task.progress * 100)}%"></span></span>
              <span class="report-table-value">${Math.round(task.progress * 100)}%</span>
            </div>`,
        )
        .join('')
    : '<p class="report-empty">Активных заданий нет.</p>';

  const element = makeScreen(`
    <div class="screen report-screen">
      <header class="screen-head">
        <button class="icon-button" type="button" data-action="back" aria-label="Назад">←</button>
        <span class="screen-head-title">Родителям</span>
        <span class="screen-head-spacer" aria-hidden="true"></span>
      </header>

      <p class="report-note">Только этот профиль. Без сравнений с другими детьми и без личных данных.</p>

      <div class="report-summary">
        <div class="report-stat">
          <span class="report-stat-label">Средний K</span>
          <strong>${Math.round(overallK * 100)}%</strong>
        </div>
        <div class="report-stat">
          <span class="report-stat-label">Точность 10 забегов</span>
          <strong>${Math.round(accuracyLast10 * 100)}%</strong>
        </div>
      </div>

      <section class="report-card">
        <h2>Средний K по таблицам</h2>
        <div class="report-table-list">${tableRows}</div>
      </section>

      <section class="report-card">
        <h2>5 слабых фактов</h2>
        <div class="weak-list">${weakRows}</div>
      </section>

      <section class="report-card">
        <h2>Всего</h2>
        <div class="report-totals">
          <div class="report-total"><strong>${totals.answers}</strong><span>ответов</span></div>
          <div class="report-total"><strong>${totals.corrections}</strong><span>корректировок</span></div>
          <div class="report-total"><strong>${totals.hints}</strong><span>подсказок</span></div>
        </div>
      </section>

      <section class="report-card">
        <h2>Прогресс заданий</h2>
        ${tasksHtml}
      </section>

      <div class="report-actions">
        <button class="btn" type="button" data-action="back">Назад</button>
        <button class="btn btn-primary" type="button" data-action="tasks">Задания</button>
      </div>
    </div>
  `);

  bindActions(element, {
    back: openMenu,
    tasks: openTasks,
  });

  setScreen(element);
}

/* ------------------------------------------------------------------ */
/* Physical keyboard                                                   */
/* ------------------------------------------------------------------ */

function bindKeyboard(): void {
  if (keyboardBound) return;
  keyboardBound = true;

  window.addEventListener('keydown', (event) => {
    if (event.repeat) return;

    if (screen === 'training' && trainingSession) {
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        trainingSession.keypad?.flash(event.key);
        handleTrainingDigit(Number(event.key));
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        trainingSession.keypad?.flash('back');
        handleTrainingBackspace();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        trainingSession.keypad?.flash('done');
        handleTrainingDone();
      }
      return;
    }

    if (screen !== 'run' || !runSession) return;

    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      runSession.keypad?.flash(event.key);
      handleDigit(Number(event.key));
      return;
    }
    if (event.key === 'Backspace') {
      event.preventDefault();
      runSession.keypad?.flash('back');
      handleBackspace();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      runSession.keypad?.flash('done');
      handleDone();
    }
  });
}

