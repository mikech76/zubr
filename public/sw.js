/* Зубрёжик service worker: offline after first visit. */
// Cache version and asset list are build-time placeholders replaced by
// `tools/inject-sw.mjs` (postbuild), so hashed Vite assets are precached too.
const CACHE_VERSION = '__CACHE_VERSION__';
const CACHE_NAME = `zubr-static-${CACHE_VERSION}`;

// Hashed JS/CSS emitted into `dist/assets`; injected as JSON by the build.
const PRECACHE_ASSETS = [ /* __PRECACHE_ASSETS__ */ ];

// Relative to the service worker's own URL, so the same file works for
// base `/zubr/`, `/` and `./` without rebuilding it per platform.
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable.svg',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  './icon-180.png',
  ...PRECACHE_ASSETS,
];

const resolveUrl = (path) => new URL(path, self.registration.scope).href;

const OFFLINE_FALLBACK = new URL('index.html', self.registration.scope).pathname;

// Vite preview (and some CDNs) add `Vary: Origin`. The Cache API then refuses
// to match a plain URL/Request without an Origin header, so strip `Vary`
// before storing: these are public static same-origin assets, not CORS variants.
async function putCache(cache, request, response) {
  const headers = new Headers(response.headers);
  headers.delete('vary');
  const body = await response.clone().blob();
  await cache.put(
    request,
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          const request = new Request(resolveUrl(url));
          const response = await fetch(request, { cache: 'reload' });
          if (!response.ok) {
            throw new Error(`precache ${url}: HTTP ${response.status}`);
          }
          await putCache(cache, request, response);
        }),
      ),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Never touch non-GET requests.
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  event.respondWith(cacheFirst(request));
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }

  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      await putCache(cache, request, response);
    }
    return response;
  } catch (error) {
    // Nothing cached and network is down: let the browser handle the failure.
    return Response.error();
  }
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  const scope = self.registration.scope;
  const indexKey = resolveUrl('./index.html');

  try {
    const response = await fetch(request);
    if (response && response.ok) {
      await putCache(cache, request, response);
      if (request.url === scope || request.url === indexKey) {
        await putCache(cache, indexKey, response);
      }
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    const fallback = await cache.match(OFFLINE_FALLBACK);
    if (fallback) {
      return fallback;
    }
    return Response.error();
  }
}
