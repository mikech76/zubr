/**
 * Postbuild: подставить в `dist/sw.js` hashed-ассеты Vite и новую версию кэша.
 *
 * Vite копирует `public/sw.js` в `dist/` как есть. Этот шаг читает `dist/assets`,
 * собирает `./assets/<file>` для `.js`/`.css`, заменяет маркеры
 * `__PRECACHE_ASSETS__` и `__CACHE_VERSION__` и падает с кодом 1, если маркеры
 * остались (значит, service worker собран не так, как ожидает precache).
 *
 *   node tools/inject-sw.mjs
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const assetsDir = join(distDir, 'assets');
const swPath = join(distDir, 'sw.js');

const entries = await readdir(assetsDir).catch((error) => {
  console.error(`inject-sw: не удалось прочитать ${assetsDir}: ${error.message}`);
  process.exit(1);
});

const assets = entries
  .filter((file) => /\.(js|css)$/i.test(file))
  .sort()
  .map((file) => `./assets/${file}`);

if (assets.length === 0) {
  console.error('inject-sw: в dist/assets нет .js/.css — precache будет пустым');
  process.exit(1);
}

let sw = await readFile(swPath, 'utf8');

// `public/sw.js` содержит валидную заглушку `[ /* __PRECACHE_ASSETS__ */ ]`.
// Заменяем её целиком, иначе маркер оказался бы внутри комментария.
const stub = /\[\s*\/\*\s*__PRECACHE_ASSETS__\s*\*\/\s*\]/;
if (!stub.test(sw)) {
  console.error('inject-sw: в dist/sw.js нет заглушки [ /* __PRECACHE_ASSETS__ */ ]');
  process.exit(1);
}

const version = `v4-${Date.now()}`;
sw = sw.replace(stub, JSON.stringify(assets));
sw = sw.replaceAll('__CACHE_VERSION__', version);

if (sw.includes('__CACHE_VERSION__') || sw.includes('__PRECACHE_ASSETS__')) {
  console.error('inject-sw: в dist/sw.js остались маркеры — отказываюсь публиковать');
  process.exit(1);
}

await writeFile(swPath, sw, 'utf8');
console.log(
  `inject-sw: ${version}, precache ${assets.length} asset(s): ${assets.join(', ')}`,
);
