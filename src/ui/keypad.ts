import { ruNumber } from './audio';

export interface KeypadOptions {
  onDigit?: (digit: number) => void;
  onDone?: () => void;
  onBackspace?: () => void;
}

export type KeypadKey = string;

export interface KeypadHandle {
  element: HTMLElement;
  setBuffer(value: string): void;
  setEnabled(enabled: boolean): void;
  /** Подсветить/уронить кнопку на 80–120 мс (физическая клавиатура). */
  flash(key: KeypadKey): void;
  destroy(): void;
}

const DIGIT_NAMES: Record<number, string> = {
  0: 'ноль',
  1: 'один',
  2: 'два',
  3: 'три',
  4: 'четыре',
  5: 'пять',
  6: 'шесть',
  7: 'семь',
  8: 'восемь',
  9: 'девять',
};

const FLASH_MS = 110;

/** Две панели 1–5 / 6–0 с буфером и «Готово» в центре. */
export function createKeypad(options: KeypadOptions = {}): KeypadHandle {
  const element = document.createElement('div');
  element.className = 'keypad';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Числовая клавиатура');

  const left = document.createElement('div');
  left.className = 'keypad-panel keypad-panel-left';

  const center = document.createElement('div');
  center.className = 'keypad-center';

  const right = document.createElement('div');
  right.className = 'keypad-panel keypad-panel-right';

  const buffer = document.createElement('div');
  buffer.className = 'keypad-buffer';
  buffer.setAttribute('aria-live', 'polite');
  buffer.setAttribute('aria-label', 'Ввод ответа');
  const bufferText = document.createElement('span');
  bufferText.className = 'keypad-buffer-text';
  bufferText.textContent = '—';
  buffer.append(bufferText);

  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'keypad-action keypad-done';
  done.dataset.action = 'done';
  done.textContent = 'Готово';
  done.setAttribute('aria-label', 'Готово, отправить ответ');
  done.disabled = true;

  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'keypad-action keypad-back';
  back.dataset.action = 'back';
  back.textContent = '⌫';
  back.setAttribute('aria-label', 'Стереть последнюю цифру');

  center.append(buffer, done, back);

  function makeDigit(digit: number): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'keypad-digit';
    button.dataset.digit = String(digit);
    button.textContent = String(digit);
    button.setAttribute('aria-label', `клавиша ${DIGIT_NAMES[digit] ?? digit}`);
    return button;
  }

  for (let digit = 1; digit <= 5; digit += 1) left.append(makeDigit(digit));
  for (let digit = 6; digit <= 9; digit += 1) right.append(makeDigit(digit));
  right.append(makeDigit(0));

  element.append(left, center, right);

  const flashTimers = new Map<HTMLElement, number>();

  function findButton(key: KeypadKey): HTMLElement | null {
    if (/^\d$/.test(key)) {
      return element.querySelector<HTMLElement>(`[data-digit="${key}"]`);
    }
    if (key === 'done') return done;
    if (key === 'back' || key === 'backspace') return back;
    return null;
  }

  function flash(key: KeypadKey): void {
    const button = findButton(key);
    if (!button) return;
    const existing = flashTimers.get(button);
    if (existing !== undefined) clearTimeout(existing);
    button.classList.remove('is-flash');
    // перезапуск анимации
    void button.offsetWidth;
    button.classList.add('is-flash');
    const timer = window.setTimeout(() => {
      button.classList.remove('is-flash');
      flashTimers.delete(button);
    }, FLASH_MS);
    flashTimers.set(button, timer);
  }

  let enabled = true;
  let hasDigits = false;

  function setBuffer(value: string): void {
    hasDigits = value.length > 0;
    bufferText.textContent = hasDigits ? value : '—';
    buffer.classList.toggle('is-empty', !hasDigits);
    done.disabled = !enabled || !hasDigits;
    const spoken = hasDigits ? ruNumber(Number(value)) : 'ничего';
    buffer.setAttribute('aria-label', `Введено ${spoken}`);
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    element.classList.toggle('is-disabled', !next);
    const buttons = element.querySelectorAll<HTMLButtonElement>('button');
    buttons.forEach((button) => {
      if (button === done) {
        button.disabled = !next || !hasDigits;
      } else {
        button.disabled = !next;
      }
    });
  }

  const onClick = (event: MouseEvent): void => {
    if (!enabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>('[data-digit], [data-action]');
    if (!button || button.disabled) return;

    const digitValue = button.dataset.digit;
    if (digitValue !== undefined) {
      flash(digitValue);
      options.onDigit?.(Number(digitValue));
      return;
    }

    if (button.dataset.action === 'done') {
      flash('done');
      options.onDone?.();
      return;
    }

    if (button.dataset.action === 'back') {
      flash('back');
      options.onBackspace?.();
    }
  };

  element.addEventListener('click', onClick);

  setBuffer('');

  return {
    element,
    setBuffer,
    setEnabled,
    flash,
    destroy(): void {
      element.removeEventListener('click', onClick);
      for (const timer of flashTimers.values()) clearTimeout(timer);
      flashTimers.clear();
    },
  };
}
