/**
 * 注册 Web / PWA 视频分片缓存 Service Worker。
 *
 * 兼容部署在子路径（如 https://zqryv.github.io/ZTV/）的场景：从当前页面路径
 * 反推部署前缀，再按相对前缀注册 sw.js 与 scope，绝不写死域名或根目录。
 * 注册失败静默降级为在线播放，不影响主流程。
 */
import { Platform } from 'react-native';

export function resolveServiceWorkerUrls(
  pagePath: string
): { scriptUrl: string; scope: string } | null {
  const raw = String(pagePath || '').split('?')[0].split('#')[0];
  if (!raw.startsWith('/')) return null;
  const dir = raw.replace(/\/[^/]*$/, '/');
  const scope = dir.endsWith('/') ? dir : `${dir}/`;
  return { scriptUrl: `${scope}sw.js`, scope };
}

export async function registerVideoCacheServiceWorker(): Promise<boolean> {
  if (Platform.OS !== 'web') return false;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const sw = (navigator as any).serviceWorker;
  if (!sw?.register) return false;
  try {
    const urls = resolveServiceWorkerUrls(window.location.pathname);
    if (!urls) return false;
    await sw.register(urls.scriptUrl, { scope: urls.scope });
    return true;
  } catch {
    return false;
  }
}
