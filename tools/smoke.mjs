/**
 * Smoke-тест production-сборки «Зубрёжик» в реальном Chrome через Puppeteer.
 *
 *   node tools/smoke.mjs
 *   SMOKE_URL=https://.../ node tools/smoke.mjs
 *
 * Проверяет: профили -> создание -> меню -> забег (ошибка + корректировка +
 * остальные ответы) -> результат -> перезагрузка -> тренировка/карта/задания
 * и отчёт через шлюз удержания. Падает с кодом 1 при любой регрессии.
 */
import puppeteer from 'puppeteer-core';

const URL = process.env.SMOKE_URL ?? 'https://mikech76.github.io/zubr/';
const CHROME =
  process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const steps = [];
const failures = [];

function pass(name, detail = '') {
  steps.push({ ok: true, name, detail });
  console.log(`  ✔ ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, detail = '') {
  steps.push({ ok: false, name, detail });
  failures.push({ name, detail });
  console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
}

function assert(condition, name, detail = '') {
  if (condition) pass(name, detail);
  else fail(name, detail);
}

function parseExample(text) {
  const nums = String(text)
    .match(/\d+/g)
    ?.map(Number)
    .filter((n) => Number.isFinite(n));
  if (!nums || nums.length < 2) return null;
  return { a: nums[0], b: nums[1], answer: nums[0] * nums[1] };
}

async function readExample(page) {
  const raw = await page.$eval('.example', (el) => el.getAttribute('aria-label') || el.textContent || '');
  const parsed = parseExample(raw);
  if (!parsed) throw new Error(`Не удалось разобрать пример: "${raw}"`);
  return { ...parsed, raw };
}

async function readHeight(page) {
  try {
    const value = await page.$eval('[data-hud="height"]', (el) => el.textContent ?? '');
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function hasVisible(page, selector) {
  try {
    const el = await page.$(selector);
    if (!el) return false;
    const visible = await el.evaluate((node) => {
      const style = getComputedStyle(node);
      return (
        !node.hidden &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        node.getClientRects().length > 0
      );
    });
    return visible;
  } catch {
    return false;
  }
}

async function click(page, selector) {
  await page.waitForSelector(selector, { visible: true, timeout: 15000 });
  await page.click(selector);
}

/** Ввести число на клавиатуре: 2 цифры отправляются сами, 1 — через «Готово». */
async function typeAnswer(page, value) {
  const digits = String(value);
  for (const digit of digits) {
    await click(page, `.keypad [data-digit="${digit}"]`);
    await sleep(20);
  }
  if (digits.length === 1) {
    await click(page, '.keypad [data-action="done"]');
  }
}

async function waitExampleChange(page, previousRaw, timeout = 8000) {
  await page.waitForFunction(
    (prev) => {
      const el = document.querySelector('.example');
      if (!el) return true;
      const raw = el.getAttribute('aria-label') || el.textContent || '';
      return raw !== prev || !!document.querySelector('.result-screen');
    },
    { timeout },
    previousRaw,
  );
}

async function holdGate(page, targetSelector, label) {
  const button = await page.waitForSelector('.gate-modal [data-action="hold"]', {
    visible: true,
    timeout: 15000,
  });
  const box = await button.boundingBox();
  if (!box) throw new Error('Кнопка шлюза без размеров');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(3200);
  await page.mouse.up();
  await page.waitForSelector(targetSelector, { visible: true, timeout: 15000 });
  pass(`${label}: экран открылся после удержания 3,2 с`, targetSelector);
}

async function main() {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio'],
    defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
  });

  const page = await browser.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err?.stack || String(err));
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.url()} — ${req.failure()?.errorText ?? 'failed'}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.url()} — HTTP ${res.status()}`);
  });

  try {
    console.log(`\nSmoke: ${URL}\n`);
    console.log('[1] Загрузка и экран профилей');
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('.profiles-screen', { visible: true, timeout: 30000 });
    pass('Открылся .profiles-screen');

    console.log('[2] Создание профиля');
    await click(page, '[data-create]');
    await page.waitForSelector('.creator-modal', { visible: true, timeout: 10000 });
    pass('Открылся .creator-modal');
    await click(page, '.creator-modal [data-action="create"]');
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 15000 });
    pass('После создания открылся .menu-screen');
    const profileLabel = await page.$eval('.profile-chip-label', (el) => el.textContent?.trim() ?? '');

    console.log('[3] Забег: неверный первый ответ + корректировка');
    await click(page, '.menu-screen [data-action="play"]');
    await page.waitForSelector('.run-screen', { visible: true, timeout: 15000 });
    await page.waitForSelector('.run-screen .keypad', { visible: true, timeout: 15000 });
    pass('Открылся .run-screen с клавиатурой');

    const startHeight = await readHeight(page);
    const first = await readExample(page);
    pass('Прочитан первый пример', `${first.a} × ${first.b} = ${first.answer}`);

    const wrong = first.answer + 1;
    if (wrong > 99) throw new Error(`Неверный ответ вне панели: ${wrong}`);
    await typeAnswer(page, wrong);
    await page.waitForSelector('.answer-reveal', { visible: true, timeout: 5000 });
    const revealText = await page.$eval('.answer-reveal', (el) => el.textContent?.trim() ?? '');
    pass('Показан .answer-reveal', revealText);

    // Показ ответа 1,5–2 с, затем клавиатура снова доступна.
    const revealedAt = Date.now();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.answer-reveal');
        return !el || el.hidden || el.getClientRects().length === 0;
      },
      { timeout: 5000 },
    );
    const revealMs = Date.now() - revealedAt;
    assert(revealMs >= 1200, 'Показ ответа длится >= 1,2 с', `${revealMs} мс`);

    // Дожидаемся разблокировки клавиатуры и вводим правильный ответ.
    await page.waitForFunction(
      () => {
        const done = document.querySelector('.keypad [data-action="done"]');
        const disabledKeys = document.querySelectorAll('.keypad [data-digit][disabled]');
        return !!done && disabledKeys.length === 0;
      },
      { timeout: 5000 },
    );
    await typeAnswer(page, first.answer);
    await waitExampleChange(page, first.raw);
    const afterCorrectionHeight = await readHeight(page);
    const second = await readExample(page);
    pass('Появился следующий пример', `${second.a} × ${second.b} = ${second.answer}`);

    if (startHeight === null || afterCorrectionHeight === null) {
      fail('Не удалось прочитать высоту из HUD');
    } else {
      const delta = afterCorrectionHeight - startHeight;
      // Правило: ошибка −2, корректировка +1 → чистый итог карточки −1.
      // Высота на экране не ниже 0, поэтому при старте 0 видим 0 (долг −1).
      const expected = Math.max(0, startHeight - 1);
      assert(
        afterCorrectionHeight === expected,
        'Высота после корректировки: чистый итог карточки −1 (с полом 0)',
        `старт ${startHeight} -> ${afterCorrectionHeight} (дельта ${delta >= 0 ? '+' : ''}${delta}); ожидалось max(0, ${startHeight} − 1) = ${expected}`,
      );
    }

    console.log('[4] Прохождение оставшихся примеров');
    let guard = 0;
    let lastRaw = second.raw;
    while (!(await hasVisible(page, '.result-screen'))) {
      guard += 1;
      if (guard > 30) throw new Error('Слишком много вопросов без результата');
      if (!(await hasVisible(page, '.run-screen'))) break;
      const current = await readExample(page);
      lastRaw = current.raw;
      await typeAnswer(page, current.answer);
      await waitExampleChange(page, lastRaw);
      await sleep(30);
    }
    await page.waitForSelector('.result-screen', { visible: true, timeout: 10000 });
    pass('Открылся .result-screen', `вопросов обработано: ${guard}`);

    const resultHeight = await page.$eval('.result-height strong', (el) => el.textContent?.trim() ?? '');
    const resultStats = await page.$$eval('.result-stat strong', (els) =>
      els.map((el) => el.textContent?.trim() ?? ''),
    );
    assert(resultHeight.length > 0, 'Результат содержит высоту', resultHeight);
    assert(resultStats.length >= 2, 'Результат содержит очки и точность', resultStats.join(' · '));
    // Ровно одна ошибочная первая попытка => height = max(0, 25 − 2·1) = 23.
    const expectedResultHeight = Math.max(0, 25 - 2 * 1);
    assert(
      Number(resultHeight) === expectedResultHeight,
      'Итоговая высота по формуле max(0, 25 − 2e)',
      `высота ${resultHeight}, ошибок 1, ожидалось ${expectedResultHeight}`,
    );

    console.log('[4c] Последняя карточка: ошибка → корректировка → height 23');
    await click(page, '.result-screen [data-action="again"]');
    await page.waitForSelector('.run-screen', { visible: true, timeout: 15000 });
    await page.waitForSelector('.run-screen .keypad', { visible: true, timeout: 15000 });
    pass('Новый забег открылся после «Ещё»');

    // 24 верных первых ответа: высота поднимается до 24, последняя карточка — 25-я.
    for (let i = 0; i < 24; i += 1) {
      const ex = await readExample(page);
      await typeAnswer(page, ex.answer);
      await waitExampleChange(page, ex.raw);
    }
    const preLastHeight = await readHeight(page);
    assert(preLastHeight === 24, 'Перед последней карточкой высота 24', String(preLastHeight));

    const last = await readExample(page);
    const lastWrong = last.answer + 1;
    if (lastWrong > 99) throw new Error(`Неверный ответ вне панели: ${lastWrong}`);
    await typeAnswer(page, lastWrong);

    // Ключевая проверка: после ошибки на 25-й карточке сначала показ ответа,
    // и только потом (после корректировки) — результат. Если раньше появился
    // .result-screen, забег завершился без корректировки — это FAIL.
    const firstEvent = await page.waitForFunction(
      () => {
        const visible = (node) => {
          if (!node) return false;
          const style = getComputedStyle(node);
          return (
            !node.hidden &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            node.getClientRects().length > 0
          );
        };
        if (visible(document.querySelector('.result-screen'))) return 'result';
        if (visible(document.querySelector('.answer-reveal'))) return 'reveal';
        return false;
      },
      { timeout: 6000, polling: 50 },
    );
    const firstEventKind = await firstEvent.jsonValue();
    assert(
      firstEventKind === 'reveal',
      'После ошибки на последней карточке сначала показан ответ, а не результат',
      firstEventKind,
    );
    if (firstEventKind !== 'reveal') {
      throw new Error('Забег завершился до корректировки последней карточки');
    }

    // Дождаться скрытия показа ответа и разблокировки клавиатуры.
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.answer-reveal');
        return !el || el.hidden || el.getClientRects().length === 0;
      },
      { timeout: 5000 },
    );
    await page.waitForFunction(
      () => document.querySelectorAll('.keypad [data-digit][disabled]').length === 0,
      { timeout: 5000 },
    );
    await typeAnswer(page, last.answer);

    await page.waitForSelector('.result-screen', { visible: true, timeout: 10000 });
    const finalHeight = await page.$eval('.result-height strong', (el) => el.textContent?.trim() ?? '');
    const finalText = await page.$eval('.result-screen', (el) => el.textContent ?? '');
    assert(Number(finalHeight) === 23, 'Итоговая высота ровно 23 после корректировки', finalHeight);
    assert(/23/.test(finalText), 'Результат содержит «23»');

    console.log('[4b] Буквальный −1 от старта при ненулевой высоте');
    await click(page, '.result-screen [data-action="again"]');
    await page.waitForSelector('.run-screen .keypad', { visible: true, timeout: 15000 });
    // Два верных первых ответа: высота 2, ошибка −2 не упирается в пол.
    for (let i = 0; i < 2; i += 1) {
      const ex = await readExample(page);
      await typeAnswer(page, ex.answer);
      await waitExampleChange(page, ex.raw);
    }
    const nonzeroStart = await readHeight(page);
    const errCard = await readExample(page);
    await typeAnswer(page, errCard.answer + 1);
    await page.waitForSelector('.answer-reveal', { visible: true, timeout: 5000 });
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.answer-reveal');
        return !el || el.hidden || el.getClientRects().length === 0;
      },
      { timeout: 5000 },
    );
    await page.waitForFunction(
      () => document.querySelectorAll('.keypad [data-digit][disabled]').length === 0,
      { timeout: 5000 },
    );
    await typeAnswer(page, errCard.answer);
    await waitExampleChange(page, errCard.raw);
    const nonzeroAfter = await readHeight(page);
    assert(
      nonzeroStart !== null && nonzeroAfter === nonzeroStart - 1,
      'Высота карточки с ошибкой и корректировкой: буквально −1',
      `${nonzeroStart} -> ${nonzeroAfter}`,
    );
    await click(page, '.run-screen [data-action="exit"]');
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 15000 });

    console.log('[5] Перезагрузка и сохранение профиля');
    await sleep(800); // дать дебаунсу сохранения сработать
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 30000 });
    const profileScreen = await hasVisible(page, '.profiles-screen');
    const reloadedLabel = await page.$eval('.profile-chip-label', (el) => el.textContent?.trim() ?? '');
    assert(!profileScreen, 'После перезагрузки нет экрана создания профиля');
    assert(
      reloadedLabel === profileLabel,
      'После перезагрузки открыт тот же профиль',
      `"${reloadedLabel}"`,
    );

    console.log('[5b] Офлайн: service worker и precache hashed-ассетов');
    const swState = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false };
      const registration = await navigator.serviceWorker.ready;
      return {
        supported: true,
        scope: registration.scope,
        controller: !!navigator.serviceWorker.controller,
      };
    });
    assert(swState.supported, 'Service worker поддерживается браузером');
    if (!swState.supported) throw new Error('Service worker недоступен');
    pass('navigator.serviceWorker.ready разрешён', swState.scope);

    // Первый визит мог пройти до регистрации SW: при необходимости
    // перезагружаемся, чтобы страница попала под контроль service worker.
    if (!swState.controller) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForSelector('.menu-screen, .profiles-screen', { visible: true, timeout: 30000 });
      const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
      assert(controlled, 'SW контролирует страницу после reload');
      if (!controlled) throw new Error('Service worker не взял страницу под контроль');
    } else {
      pass('SW контролирует страницу сразу после ready', swState.scope);
    }

    const moduleSrc = await page.$eval('script[type="module"][src]', (el) => el.src);
    // Установка и запись precache могут завершиться чуть позже ready — поллим.
    let cachedModule = null;
    for (let attempt = 0; attempt < 20 && cachedModule === null; attempt += 1) {
      cachedModule = await page.evaluate(async (url) => {
        const hit = await caches.match(url);
        return hit ? { ok: hit.ok, status: hit.status } : null;
      }, moduleSrc);
      if (cachedModule === null) await sleep(150);
    }
    assert(
      cachedModule !== null && cachedModule.ok,
      'Hashed JS лежит в precache service worker',
      `${moduleSrc} -> ${cachedModule ? `HTTP ${cachedModule.status}` : 'нет в кэше'}`,
    );

    await page.setOfflineMode(true);
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForSelector('.menu-screen, .profiles-screen', { visible: true, timeout: 20000 });
      const offlineTitle = await page.title();
      const offlineHeading = await page.$eval('h1', (el) => el.textContent?.trim() ?? '');
      assert(offlineTitle === 'Зубрёжик', 'Офлайн-reload: заголовок страницы «Зубрёжик»', offlineTitle);
      assert(
        offlineHeading.length > 0,
        'Офлайн-reload: экран отрисован, заголовок на месте',
        offlineHeading,
      );
    } finally {
      await page.setOfflineMode(false);
    }
    pass('Офлайн-reload проверен: приложение открылось без сети');

    console.log('[6] Тренировка и карта из меню');
    await click(page, '.menu-screen [data-action="training"]');
    await page.waitForSelector('.setup-screen', { visible: true, timeout: 15000 });
    pass('Тренировка: открылся .setup-screen');
    await click(page, '.setup-screen [data-action="back"]');
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 15000 });

    await click(page, '.menu-screen [data-action="map"]');
    await page.waitForSelector('.map-screen', { visible: true, timeout: 15000 });
    pass('Карта: открылся .map-screen');
    await click(page, '.map-screen [data-action="back"]');
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 15000 });

    console.log('[7] Задания через шлюз удержания');
    await click(page, '.menu-screen [data-action="tasks"]');
    await page.waitForSelector('.gate-modal', { visible: true, timeout: 15000 });
    pass('Задания: открылся шлюз .gate-modal');
    await holdGate(page, '.tasks-screen', 'Задания');
    await click(page, '.tasks-screen [data-action="back"]');
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 15000 });

    console.log('[8] Отчёт через шлюз удержания (после перезагрузки)');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('.menu-screen', { visible: true, timeout: 30000 });
    await click(page, '.menu-screen [data-action="parents"]');
    await page.waitForSelector('.gate-modal', { visible: true, timeout: 15000 });
    pass('Родителям: открылся шлюз .gate-modal');
    await holdGate(page, '.report-screen', 'Родителям');
    const reportText = await page.$eval('.report-screen', (el) => el.textContent ?? '');
    assert(/Средний K/.test(reportText), 'Отчёт содержит сводку «Средний K»');

    console.log('[9] Ошибки страницы');
    assert(pageErrors.length === 0, 'Нет pageerror', pageErrors.join(' | '));
    const critical = consoleErrors.filter(
      (text) => !/favicon|manifest|Failed to load resource: the server responded with a status of 404/i.test(text),
    );
    assert(critical.length === 0, 'Нет критичных console error', critical.join(' | '));
    if (consoleErrors.length > 0) {
      steps.push({
        ok: true,
        name: 'Примечание: console error',
        detail: consoleErrors.join(' | '),
      });
    }
    if (failedRequests.length > 0) {
      steps.push({
        ok: true,
        name: 'Примечание: неудачные запросы',
        detail: failedRequests.join(' | '),
      });
    }
  } catch (error) {
    fail('Необработанная ошибка сценария', error?.stack || String(error));
  } finally {
    await browser.close();
  }

  console.log('\n──────── ИТОГ ────────');
  const okCount = steps.filter((s) => s.ok).length;
  console.log(`Проверок пройдено: ${okCount}/${steps.length}`);
  if (failures.length > 0) {
    console.log(`Провалов: ${failures.length}`);
    for (const f of failures) console.log(`  ✘ ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
    process.exitCode = 1;
  } else {
    console.log('Все проверки пройдены.');
  }
}

await main();
