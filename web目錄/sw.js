// 【說明】sw.js：Service Worker，在背景幫瀏覽器保存網頁檔案，沒有網路時還能打開畫面。一律先連網路，失敗才用保存的檔案；API 資料不會保存。
'use strict';
// 需求 127: the pages still open without a network. Network first, so a new version is never hidden behind an
// old copy; the saved copy is used only when the network fails. API answers and uploads are never stored here.
const CACHE = 'playground-shell-v1';
const SHELL = ['quick.html', 'studio.html', 'project.html', 'index.html', 'css/studio.css', 'css/account.css',
  'css/project.css', 'css/w04.css', 'js/theme-boot.js', 'js/theme.js', 'js/quick.js', 'js/auth.js', 'js/api.js',
  'js/dom.js', 'js/toast.js', 'favicon.svg', 'manifest.webmanifest'];

// 安裝時：先把常用檔案存起來。
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
// 啟用時：刪掉舊版本的保存檔。
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
// 每個請求都會經過這裡：不是 GET、不是本站、是 API 的都不處理。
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
