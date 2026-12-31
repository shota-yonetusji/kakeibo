// 家計簿アプリ 超高速起動＆オフライン対応 Service Worker（v3.2.0: Stale-While-Revalidate ＋ 裏更新検知 / 省エネ設計）
const CACHE_NAME = 'kakeibo-shell-v3.2.1';
const APP_SHELL = ['./', './index.html', './icon.png', './icon.png?v=1'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(req, ms) {
  if (typeof AbortController === 'undefined') return fetch(req, { cache: 'no-cache' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(req, { cache: 'no-cache', signal: controller.signal }).finally(() => clearTimeout(timer));
}

function notifyUpdateReady() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(list => list.forEach(c => { try { c.postMessage({ type: 'SW_UPDATE_READY' }); } catch (_) {} }))
    .catch(() => {});
}

function revalidateShellHtml(req, cachedRes) {
  return fetchWithTimeout(req, 6000)
    .then(async res => {
      if (res && res.ok) {
        const copyForCache = res.clone();
        const copyForDiff = cachedRes ? res.clone() : null;
        await caches.open(CACHE_NAME).then(c => c.put('./index.html', copyForCache)).catch(() => {});
        if (copyForDiff && cachedRes) {
          try {
            const [oldTxt, newTxt] = await Promise.all([cachedRes.clone().text(), copyForDiff.text()]);
            if (oldTxt && newTxt && oldTxt !== newTxt) await notifyUpdateReady();
          } catch (_) {}
        }
      }
      return res;
    })
    .catch(() => null);
}

self.addEventListener('fetch', event => {
  const req = event.request;
  // GASへのPOSTや外部URLは一切触らない（通常通信そのまま）
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // テスト用 beta.html は常にネット直結（キャッシュ介入なし）
  if (url.pathname.endsWith('/beta.html')) return;

  // 画面本体（HTML遷移）は Stale-While-Revalidate：
  // 端末内キャッシュから 0.05 秒で即起動し、裏側で最新版を静かに更新（差分があればクライアントへ通知）
  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith(
      caches.match('./index.html')
        .then(cached => cached || caches.match('./'))
        .then(cached => {
          const networkPromise = revalidateShellHtml(req, cached);
          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          return networkPromise.then(res => res || caches.match('./index.html'));
        })
    );
    return;
  }

  // アイコンなど同一オリジンの静的ファイルも Cache-First + 裏最新化
  if (url.pathname.endsWith('/icon.png')) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(cached => {
        const net = fetch(req)
          .then(res => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(net);
          return cached;
        }
        return net.then(res => res || caches.match(req, { ignoreSearch: true }));
      })
    );
  }
});
