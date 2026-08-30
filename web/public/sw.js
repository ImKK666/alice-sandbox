// web/public/sw.js —— Service Worker：静态资源缓存
//
// 07 §C.3 把这一条列为「✅ 做，几乎免费」：30 台机器同时首次加载时省带宽，之后秒开。
//
// ⚠️ 一处对 07 的偏离：07 写的是「Vite 有现成插件」（vite-plugin-pwa）。
//    这里手写，理由是 07 自己在「构建」一节定的**工具链故意冻结**：
//    为 40 行缓存逻辑加一个要跟着 Vite 大版本走的插件，不划算。
//
// ⚠️ **只缓存静态资源，绝不缓存 /api/**。
//    D1 是服务端权威结算，缓存了 API 就等于给客户端造了第二个事实来源 ——
//    而那正是 M5 用一整条 import 纪律在防的事（web/net/ 不许 import apply）。
//    离线重试队列同样不做：用户已定不做断网降级（D13 §C.2）。

const CACHE = 'sandbox-v1';

self.addEventListener('install', (event) => {
  // 新版本立刻接管，不等旧标签页关掉 —— 课堂上没人会去关标签页
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // API、SSE、健康检查一律直连。缓存它们会让「服务端权威」这句话失效
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') return;
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // 先网络后缓存：课堂上「拿到的是旧版本」比「慢半秒」危险得多 ——
  // 半个班跑着新版本、半个班跑着旧版本，协议对不上而现象是「有几台连不上」
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        void caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit ?? Response.error())),
  );
});
