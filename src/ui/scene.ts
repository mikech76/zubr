import type { SkinConfig } from './skins';

export type ScenePulse = 'correct' | 'wrong' | 'win';

export interface SceneHandle {
  element: HTMLElement;
  setHeight(height: number): void;
  setGhost(height: number | null): void;
  pulse(kind: ScenePulse): void;
  setSkin(skin: SkinConfig): void;
  destroy(): void;
}

const FLOORS = 25;
const CLIMB_MIN = 5;
const CLIMB_RANGE = 82;

function clampHeight(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(FLOORS, Math.max(0, value));
}

function climbPercent(height: number): number {
  return CLIMB_MIN + (clampHeight(height) / FLOORS) * CLIMB_RANGE;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (media?.matches) return true;
  } catch {
    // matchMedia не обязателен
  }
  return document.documentElement.classList.contains('reduced-motion');
}

/** Вертикальная лента на 25 ступеней: DOM/CSS, без canvas. */
export function createScene(): SceneHandle {
  const element = document.createElement('div');
  element.className = 'scene';
  element.setAttribute('aria-hidden', 'true');

  const sky = document.createElement('div');
  sky.className = 'scene-sky';

  const sun = document.createElement('div');
  sun.className = 'scene-sun';

  const clouds = document.createElement('div');
  clouds.className = 'scene-clouds';
  for (let i = 0; i < 3; i += 1) {
    const cloud = document.createElement('span');
    cloud.className = `scene-cloud scene-cloud-${i + 1}`;
    clouds.append(cloud);
  }

  const ladder = document.createElement('div');
  ladder.className = 'scene-ladder';
  const floorElements: HTMLElement[] = [];
  for (let i = 0; i < FLOORS; i += 1) {
    const floor = document.createElement('div');
    floor.className = 'scene-floor';
    if (i === 0) floor.classList.add('scene-ground');
    if (i === FLOORS - 1) floor.classList.add('scene-top');
    ladder.append(floor);
    floorElements.push(floor);
  }

  const climber = document.createElement('div');
  climber.className = 'scene-climber';
  climber.innerHTML = '<span class="scene-character">🦬</span>';

  const ghost = document.createElement('div');
  ghost.className = 'scene-ghost';
  ghost.innerHTML = '<span class="scene-ghost-character">🦬</span>';
  ghost.hidden = true;

  const particles = document.createElement('div');
  particles.className = 'scene-particles';

  const flag = document.createElement('div');
  flag.className = 'scene-flag';

  sky.append(sun, clouds);
  element.append(sky, ladder, particles, ghost, climber, flag);

  const timers = new Set<number>();
  let currentHeight = 0;

  function later(callback: () => void, delay: number): void {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      callback();
    }, delay);
    timers.add(timer);
  }

  function setHeight(height: number): void {
    currentHeight = clampHeight(height);
    climber.style.bottom = `${climbPercent(currentHeight)}%`;
    element.style.setProperty('--climb', String(currentHeight / FLOORS));
    floorElements.forEach((floor, index) => {
      floor.classList.toggle('is-reached', index < currentHeight);
      floor.classList.toggle('is-here', index === Math.round(currentHeight) - 1);
    });
  }

  function setGhost(height: number | null): void {
    if (height === null) {
      ghost.hidden = true;
      return;
    }
    ghost.hidden = false;
    ghost.style.bottom = `${climbPercent(height)}%`;
  }

  function spawnParticles(kind: ScenePulse): void {
    if (prefersReducedMotion()) return;
    const count = kind === 'win' ? 18 : 10;
    for (let i = 0; i < count; i += 1) {
      const particle = document.createElement('span');
      particle.className = `scene-particle scene-particle-${kind}`;
      const dx = (Math.random() - 0.5) * 120;
      const dy = (Math.random() - 0.2) * -90;
      particle.style.left = `calc(50% + ${(Math.random() - 0.5) * 34}px)`;
      particle.style.bottom = `${climbPercent(currentHeight) + 2}%`;
      particle.style.setProperty('--dx', `${dx.toFixed(1)}px`);
      particle.style.setProperty('--dy', `${dy.toFixed(1)}px`);
      particle.style.setProperty('--rot', `${Math.round(Math.random() * 240 - 120)}deg`);
      particle.style.animationDelay = `${(Math.random() * 80).toFixed(0)}ms`;
      particles.append(particle);
      later(() => particle.remove(), 850);
    }
  }

  function pulse(kind: ScenePulse): void {
    element.classList.remove('pulse-correct', 'pulse-wrong', 'pulse-win');
    void element.offsetWidth;
    element.classList.add(`pulse-${kind}`);
    spawnParticles(kind);
    later(() => element.classList.remove(`pulse-${kind}`), kind === 'win' ? 900 : 620);
  }

  function setSkin(skin: SkinConfig): void {
    const character = climber.querySelector<HTMLElement>('.scene-character');
    const ghostCharacter = ghost.querySelector<HTMLElement>('.scene-ghost-character');
    if (character) character.textContent = skin.character;
    if (ghostCharacter) ghostCharacter.textContent = skin.character;
    element.style.background = skin.background;
    element.style.setProperty('--amber', skin.accent);
    element.style.setProperty('--wood', skin.accent);
    const sun = element.querySelector<HTMLElement>('.scene-sun');
    if (sun) {
      sun.style.background = `radial-gradient(circle at 35% 35%, #ffffff, ${skin.accent})`;
    }
  }

  setHeight(0);

  return {
    element,
    setHeight,
    setGhost,
    pulse,
    setSkin,
    destroy(): void {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      particles.replaceChildren();
    },
  };
}
