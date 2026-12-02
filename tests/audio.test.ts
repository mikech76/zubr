import { describe, expect, it } from 'vitest';
import { MULTIPLIER_FORM, answerPhrase, questionPhrase, ruNumber } from '../src/ui/audio';

describe('традиционная озвучка', () => {
  it('ставит множитель в творительный падеж', () => {
    expect(questionPhrase(7, 8, 'traditional')).toBe('семью восемь');
    expect(questionPhrase(5, 8, 'traditional')).toBe('пятью восемь');
    expect(MULTIPLIER_FORM[2]).toBe('дважды');
    expect(MULTIPLIER_FORM[9]).toBe('девятью');
  });

  it('собирает ответ через тире', () => {
    expect(answerPhrase(5, 5, 25, 'traditional')).toBe('пятью пять — двадцать пять');
    expect(answerPhrase(5, 8, 40, 'traditional')).toBe('пятью восемь — сорок');
  });

  it('поддерживает современный и короткий стили', () => {
    expect(questionPhrase(5, 8, 'modern')).toContain('умножить на');
    expect(answerPhrase(5, 8, 40, 'modern')).toContain('умножить на');
    expect(questionPhrase(5, 8, 'short')).toBe('пять на восемь');
    expect(answerPhrase(5, 8, 40, 'short')).toContain('на');
    expect(answerPhrase(5, 8, 40, 'short')).toBe('пять на восемь — сорок');
  });
});

describe('ruNumber для стилей', () => {
  it('покрывает 11/12/21/40/100', () => {
    expect(ruNumber(11)).toBe('одиннадцать');
    expect(ruNumber(12)).toBe('двенадцать');
    expect(ruNumber(21)).toBe('двадцать один');
    expect(ruNumber(40)).toBe('сорок');
    expect(ruNumber(100)).toBe('сто');
  });
});
