/**
 * ZTV Web / PWA 视频分片缓存 Service Worker（v2.8.1）。
 *
 * 为什么需要它：
 * 原生 expo-av 播放器能直接消费本地 m3u8 文件，但 HLS 的 .ts / .m4s 分片
 * 仍由原生播放器直接请求 CDN，JS 无法拦截；Web 端则由浏览器自己发请求，
 * 可以用 Service Worker 在网络层真正缓存分片。切集、回看、重复观看时
 * 命中本地分片，显著减少缓冲与卡顿，并降低源站带宽消耗。
 *
 * 策略：
 *  - 分片（ts / m4s / aac / mp4 / webm）：cache-first，未命中回填；
 *  - m3u8 播放列表：network-first + 3s 超时回退缓存，避免直播滑窗过期；
 *  - 带 Range 的请求直接透传，避免只缓存部分字节造成后续花屏；
 *  - 条目数上限 400，超出后按插入顺序淘汰最旧的 20%，不依赖额外库。
 */
const CACHE_NAME = 'ztv-hls-cache-v1';
const MAX_ENTRIES = 400;
const PLAYLIST_TIMEOUT_MS = 3000;
const PLAYLIST_RE = /\.m3u8(?:\?|#|$)/i;
const SEGMENT_RE = /\.(?:ts|m4s|aac|mp4|webm)(?:\?|#|$)/i;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name !== CACHE_NAME && /^ztv-hls-cache-/.test(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

const trimCache = async (cache) => {
  const keys = await cache.keys();
  if (keys.length <= MAX_ENTRIES) return;
  const overflow = keys.length - Math.floor(MAX_ENTRIES * 0.8);
  for (let i = 0; i < overflow; i += 1) {
    await cache.delete(keys[i]);
  }
};

const isCacheableRequest = (request) => {
  if (request.method !== 'GET') return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return PLAYLIST_RE.test(url.pathname + url.search) || SEGMENT_RE.test(url.pathname + url.search);
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isCacheableRequest(request)) return;

  const url = new URL(request.url);
  const isPlaylist = PLAYLIST_RE.test(url.pathname + url.search);
  // Range 请求可能是播放器做精确 seek，只缓存完整 200 响应
  if (request.headers.has('Range')) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      if (!isPlaylist && cached) return cached;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PLAYLIST_TIMEOUT_MS);
      try {
        const response = await fetch(request, { signal: controller.signal });
        clearTimeout(timer);
        if (response.ok && response.status === 200) {
          const copy = response.clone();
          // 只缓存非空有效响应，避免把错误页 / 空分片写进缓存
          const looksValid = isPlaylist
            ? (await copy.clone().text()).trimStart().startsWith('#EXTM3U')
            : Number(copy.headers.get('Content-Length') || 0) >= 1024 ||
              (await copy.clone().blob()).size >= 1024;
          if (looksValid) {
            await cache.put(request, copy);
            void trimCache(cache);
          }
        }
        return response;
      } catch (error) {
        clearTimeout(timer);
        if (cached) return cached;
        throw error;
      }
    })(),
  );
});
