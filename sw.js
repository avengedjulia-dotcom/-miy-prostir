// Мій простір — офлайн-ресурси застосунку
const SCOPE = self.registration.scope;
const CACHE_PREFIX = 'mp-shell:' + SCOPE + ':';
const CACHE = CACHE_PREFIX + '10-release-candidate';
const SHELL = new Set([
  './', './index.html', './config.js', './vendor/supabase.js',
  './src/stage-one.js', './src/leisure.js', './src/media.js', './src/travel.js', './src/selfcare.js', './src/family-archive.js', './src/memories.js', './src/family-wrapped.js', './src/automations.js', './src/people-gifts.js', './src/holidays-calendar.js', './src/holiday-budget.js', './src/stage-one.css', './src/productivity.js', './src/finance-ledger.js', './src/finance-planning.js', './src/finance-reserves.js', './src/finance-obligations.js', './src/finance-recurring.js', './src/finance-analytics.js', './src/finance-exchange.js', './src/finance-integrity.js', './src/home-space.js', './src/home-chores.js', './src/home-appliances.js', './src/home-renovation.js', './src/home-utilities.js', './src/home-documents.js', './src/home-pets.js', './src/home-plants.js', './src/home-inventory.js', './src/home-food.js', './src/recipe-book.js', './src/meal-plans.js', './src/cooking-suggestions.js', './src/smart-shopping.js', './src/kitchen-analysis.js', './src/recipe-import.js', './src/recipe-ocr.js', './src/home-space.css', './src/productivity.css', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './icon-maskable-512.png', './apple-touch-icon.png',
].map(path => new URL(path, SCOPE).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([...SHELL].map(url => new Request(url, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  const ocrPath = new URL('vendor/ocr/', SCOPE).href;
  if (request.url === url.href && request.url.startsWith(ocrPath)
    && /^(?:tesseract\.min\.js|worker\.min\.js|tesseract-core-lstm\.wasm\.js|(?:eng|ukr|rus)\.traineddata\.gz)$/.test(request.url.slice(ocrPath.length))) {
    event.respondWith((async () => {
      const cache = await caches.open('mp-recipe-ocr-5.1.1-tessdata-4.1.0');
      return await cache.match(request) || fetch(request);
    })());
    return;
  }
  const isEntry = request.mode === 'navigate' &&
    (url.href === SCOPE || url.href === new URL('index.html', SCOPE).href);
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!isEntry && !SHELL.has(request.url) && !isFont) return;

  const networkFirst = isEntry || url.href === new URL('config.js', SCOPE).href;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = isEntry ? url.href : request;
    const cached = await cache.match(key);
    if (cached && !networkFirst) return cached;

    let response;
    try {
      response = await fetch(request, networkFirst ? {cache: 'no-cache'} : undefined);
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
    if (response.ok || response.type === 'opaque') {
      try {
        if (!isEntry || request.url === url.href) {
          await cache.put(key, response.clone());
        } else if (!cached) {
          // Після заміни SW відновлюємо лише адресу оболонки без параметрів.
          const shell = await fetch(url.href, {cache: 'reload'});
          if (shell.ok) await (await caches.open(CACHE)).put(key, shell);
        }
      } catch (error) {
        console.warn('Could not cache application resource', error);
      }
      return response;
    }
    return cached || response;
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const app = windows.find(client => client.url.startsWith(SCOPE));
    if (app) await app.focus();
    else await self.clients.openWindow(SCOPE);
  })());
});
