import { describe, expect, it } from 'vitest';
import { dotGridHtml } from '../src/ui/dots';

function countDots(html: string): number {
  return (html.match(/<span class="dot"><\/span>/g) ?? []).length;
}

describe('dotGridHtml', () => {
  it('рисует a×b точек и не показывает произведение', () => {
    const html = dotGridHtml(7, 8);
    expect(countDots(html)).toBe(56);
    expect(html).not.toContain('56');
    expect(html).not.toContain('= 56');
    expect(html).toContain('repeat(8, 10px)');
  });

  it('рисует 6 точек для 2×3', () => {
    const html = dotGridHtml(2, 3);
    expect(countDots(html)).toBe(6);
    expect(html).toContain('repeat(3, 10px)');
    expect(html).not.toContain('6</');
  });
});
