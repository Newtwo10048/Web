'use strict';
// 需求 127: the pages still open without a network. Network first, so a new version is never hidden behind an
// old copy; the saved copy is used only when the network fails. API answers and uploads are never stored here.
const CACHE = 'playground-shell-v1';
const SHELL = ['quick.html', 'studio.html', 'project.html', 'index.html', 'css/studio.css', 'css/account.css',
  'css/project.css', 'css/w04.css', 'js/theme-boot.js', 'js/theme.js', 'js/quick.js', 'js/auth.js', 'js/api.js',
  'js/dom.js', 'js/toast.js', 'favicon.svg', 'manifest.webmanifest'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  event.respondWith(fetch(request).then(response => {
    if (response.ok && response.type === 'basic') {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
    }
    return response;
  }).catch(() => caches.match(request, { ignoreSearch: request.mode === 'navigate' }).then(found => found || Response.error())));
});
