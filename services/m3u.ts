import Logger from '@/utils/Logger';
import { M3uTestResult } from '@/constants/LiveSources';
import { getBuiltinLiveM3u, isBuiltinLiveUrl } from './liveTv';

const logger = Logger.withTag('M3U');

export interface Channel {
  id: string;
  name: string;
  url: string;
  logo: string;
  group: string;
  /** M3U tvg-id（有则作为稳定 id 使用，便于匹配备用线路与溯源记录） */
  tvgId?: string;
}

export const parseM3U = (m3uText: string): Channel[] => {
  const parsedChannels: Channel[] = [];
  const lines = m3uText.split('\n');
  let currentChannelInfo: Partial<Channel> | null = null;

  for (const line of lines) {
    const trimmedLine = line.trim();
    if (trimmedLine.startsWith('#EXTINF:')) {
      currentChannelInfo = {}; // Start a new channel
      const commaIndex = trimmedLine.lastIndexOf(',');
      if (commaIndex !== -1) {
        currentChannelInfo.name = trimmedLine.substring(commaIndex + 1).trim();
        const attributesPart = trimmedLine.substring(8, commaIndex);
        const logoMatch = attributesPart.match(/tvg-logo="([^"]*)"/i);
        if (logoMatch && logoMatch[1]) {
          currentChannelInfo.logo = logoMatch[1];
        }
        const groupMatch = attributesPart.match(/group-title="([^"]*)"/i);
        if (groupMatch && groupMatch[1]) {
          currentChannelInfo.group = groupMatch[1];
        }
        const tvgIdMatch = attributesPart.match(/tvg-id="([^"]*)"/i);
        if (tvgIdMatch && tvgIdMatch[1]) {
          currentChannelInfo.tvgId = tvgIdMatch[1];
        }
      } else {
        currentChannelInfo.name = trimmedLine.substring(8).trim();
      }
    } else if (currentChannelInfo && trimmedLine && !trimmedLine.startsWith('#') && trimmedLine.includes('://')) {
      currentChannelInfo.url = trimmedLine;
      currentChannelInfo.id = currentChannelInfo.tvgId || currentChannelInfo.url;
      
      // Ensure all required fields are present, providing defaults if necessary
      const finalChannel: Channel = {
        id: currentChannelInfo.id,
        url: currentChannelInfo.url,
        name: currentChannelInfo.name || 'Unknown',
        logo: currentChannelInfo.logo || '',
        group: currentChannelInfo.group || 'Default',
        ...(currentChannelInfo.tvgId ? { tvgId: currentChannelInfo.tvgId } : {}),
      };
      
      parsedChannels.push(finalChannel);
      currentChannelInfo = null; // Reset for the next channel
    }
  }
  return parsedChannels;
};

/** 远程 M3U 拉取超时：防止源服务器无响应导致直播页一直转圈 */
export const M3U_FETCH_TIMEOUT_MS = 8000;

export const fetchAndParseM3u = async (m3uUrl: string): Promise<Channel[]> => {
  try {
    // 内置快照源：本地生成，离线也可立即加载，不依赖远程清单托管
    if (isBuiltinLiveUrl(m3uUrl)) {
      const localText = getBuiltinLiveM3u(m3uUrl);
      return localText ? parseM3U(localText) : [];
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), M3U_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(m3uUrl, {
        signal: controller.signal,
        headers: {
          Accept: "application/x-mpegURL, application/vnd.apple.mpegurl, text/plain, */*",
        },
      });
      if (!response.ok) {
        throw new Error(`Failed to fetch M3U: ${response.status} ${response.statusText || ''}`.trim());
      }
      const m3uText = await response.text();
      return parseM3U(m3uText);
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    logger.info("Error fetching or parsing M3U:", error);
    return []; // Return empty array on error
  }
};

/**
 * 测试 M3U 地址可用性：内置源本地校验频道数；远程源带超时拉取并解析，返回频道数量。
 * 超时后主动 Abort，避免 Android TV 上长时间卡住 UI。
 */
export const testM3uUrl = async (
  url: string,
  timeoutMs: number = 10000
): Promise<M3uTestResult> => {
  const startTime = Date.now();
  const trimmed = (url || '').trim();
  if (!trimmed) {
    return { ok: false, channelCount: 0, error: 'M3U 地址不能为空', durationMs: 0 };
  }

  if (isBuiltinLiveUrl(trimmed)) {
    const localText = getBuiltinLiveM3u(trimmed);
    const channels = localText ? parseM3U(localText) : [];
    return {
      ok: channels.length > 0,
      channelCount: channels.length,
      error: channels.length > 0 ? undefined : '内置频道列表为空',
      durationMs: Date.now() - startTime,
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(trimmed, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
    }
    const text = await response.text();
    const channels = parseM3U(text);
    return {
      ok: channels.length > 0,
      channelCount: channels.length,
      error: channels.length > 0 ? undefined : '未解析到任何频道，请检查地址内容',
      durationMs: Date.now() - startTime,
    };
  } catch (error: any) {
    const aborted = error?.name === 'AbortError';
    return {
      ok: false,
      channelCount: 0,
      error: aborted
        ? `连接超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`
        : error?.message || '连接失败，请检查地址与网络',
      durationMs: Date.now() - startTime,
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

export const getPlayableUrl = (originalUrl: string | null): string | null => {
  if (!originalUrl) {
    return null;
  }
  // In React Native, we use the proxy for all http streams to avoid potential issues.
  // if (originalUrl.toLowerCase().startsWith('http://')) {
  //   // Use the baseURL from the existing api instance.
  //   if (!api.baseURL) {
  //       console.warn("API base URL is not set. Cannot create proxy URL.")
  //       return originalUrl; // Fallback to original URL
  //   }
  //   return `${api.baseURL}/proxy?url=${encodeURIComponent(originalUrl)}`;
  // }
  // HTTPS streams can be played directly.
  return originalUrl;
};
