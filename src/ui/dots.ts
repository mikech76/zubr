/**
 * Сетка точек для подсказки в тренировке.
 *
 * Показывает `a` рядов по `b` точек — ребёнок сам пересчитывает количество,
 * поэтому в разметке нет ни числа-ответа, ни произведения. Только точки.
 * Число столбцов задаётся inline-стилем, чтобы сетка не зависела от CSS-сборки.
 */
export function dotGridHtml(a: number, b: number): string {
  const rows = Number.isFinite(a) ? Math.max(0, Math.floor(a)) : 0;
  const cols = Number.isFinite(b) ? Math.max(0, Math.floor(b)) : 0;

  let dots = '';
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      dots += '<span class="dot"></span>';
    }
  }

  return (
    `<div class="dot-grid" style="grid-template-columns: repeat(${cols}, 10px)">` +
    `${dots}</div>`
  );
}
