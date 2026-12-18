import AsyncStorage from "@react-native-async-storage/async-storage";

// region: --- Interface Definitions ---
export interface DoubanItem {
  title: string;
  poster: string;
  rate?: string;
}

export interface DoubanResponse {
  code: number;
  message: string;
  list: DoubanItem[];
}

export interface VideoDetail {
  id: string;
  title: string;
  poster: string;
  source: string;
  source_name: string;
  desc?: string;
  type?: string;
  year?: string;
  area?: string;
  director?: string;
  actor?: string;
  remarks?: string;
}

export interface SearchResult {
  id: number;
  title: string;
  poster: string;
  episodes: string[];
  source: string;
  source_name: string;
  class?: string;
  year: string;
  desc?: string;
  type_name?: string;
}

export interface Favorite {
  cover: string;
  title: string;
  source_name: string;
  total_episodes: number;
  search_title: string;
  year: string;
  save_time?: number;
}

export interface PlayRecord {
  title: string;
  source_name: string;
  cover: string;
  index: number;
  total_episodes: number;
  play_time: number;
  total_time: number;
  save_time: number;
  year: string;
}

export interface ApiSite {
  key: string;
  api: string;
  name: string;
  detail?: string;
}

export interface ServerConfig {
  SiteName: string;
  StorageType: "localstorage" | "redis" | string;
}

/**
 * 把后端响应里「列表」部分取出来。
 *
 * 不同版本 / 不同部署的 ZTV 后端对同一接口的包装并不一致：
 * 有的直接返回数组，有的包成 `{ results: [] }`、`{ data: { list: [] } }`、
 * `{ resources: [] }`。旧实现只认一种，遇到别的形态就会得到 undefined，
 * 界面表现为「搜索不到任何内容」。这里统一摊平成数组，其余逻辑不再关心包装。
 */
const extractList = (payload: unknown, keys: string[]): any[] => {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      const nested = extractList(value, keys);
      if (nested.length > 0) return nested;
    }
  }
  return [];
};

/** 把采集源条目规整成统一字段（兼容 key/id/source、api/url 等写法） */
const normalizeSite = (raw: any): ApiSite | null => {
  if (!raw || typeof raw !== "object") return null;
  const key = String(raw.key ?? raw.id ?? raw.source ?? "").trim();
  if (!key) return null;
  return {
    key,
    api: String(raw.api ?? raw.apiUrl ?? raw.url ?? ""),
    name: String(raw.name ?? raw.label ?? raw.title ?? key),
    detail: raw.detail,
  };
};

/**
 * 把搜索结果条目补齐界面必需字段。
 *
 * 部分源用 `name` / `pic` / `cover`，界面与分组逻辑认的是 `title` / `poster`；
 * 只映射缺失字段，已有字段保持原样，避免覆盖掉源站更精确的数据。
 */
const normalizeSearchItem = (raw: any): SearchResult | null => {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title ?? raw.name ?? raw.vod_name ?? "").trim();
  if (!title) return null;
  return {
    ...raw,
    title,
    poster: raw.poster ?? raw.pic ?? raw.cover ?? raw.vod_pic ?? "",
    source: String(raw.source ?? raw.source_key ?? raw.site ?? ""),
    source_name: String(raw.source_name ?? raw.sourceName ?? raw.site_name ?? ""),
    year: raw.year === undefined || raw.year === null ? "" : String(raw.year),
  } as SearchResult;
};

export class API {
  public baseURL: string = "";

  // 会话恢复回调（由 authStore 注册），401 时自动重登并重试一次
  private sessionRestorer: (() => Promise<boolean>) | null = null;

  /** 单次请求默认超时（毫秒）。避免网络异常时无限挂起导致界面卡顿。 */
  private static readonly DEFAULT_TIMEOUT_MS = 12000;

  constructor(baseURL?: string) {
    if (baseURL) {
      this.baseURL = baseURL;
    }
  }

  public setBaseUrl(url: string) {
    this.baseURL = url;
  }

  public setSessionRestorer(restorer: (() => Promise<boolean>) | null) {
    this.sessionRestorer = restorer;
  }

  /**
   * 带超时的 fetch：任何请求超过 DEFAULT_TIMEOUT_MS 未完成即主动 Abort，
   * 避免弱网 / 服务器无响应时界面长期卡顿。外部传入的 signal（如搜索取消）
   * 仍会被尊重——任一 signal 触发都会中止请求。
   */
  private async _fetchWithTimeout(
    fullUrl: string,
    options: RequestInit = {},
    timeoutMs: number = API.DEFAULT_TIMEOUT_MS
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const externalSignal = options.signal;

    // 外部 signal 取消时联动中止内部 controller
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    try {
      return await fetch(fullUrl, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  private async _fetch(url: string, options: RequestInit = {}): Promise<Response> {
    if (!this.baseURL) {
      throw new Error("API_URL_NOT_SET");
    }

    // 框架默认会携带 cookie，无需手动设置
    const fullUrl = `${this.baseURL}${url}`;
    const response = await this._fetchWithTimeout(fullUrl, options);

    if (response.status === 401) {
      // 会话过期：自动重登后重试一次（登录接口本身除外，避免循环）
      if (this.sessionRestorer && !url.startsWith("/api/login")) {
        const restored = await this.sessionRestorer();
        if (restored) {
          const retryResponse = await this._fetchWithTimeout(fullUrl, options);
          if (retryResponse.status === 401) {
            throw new Error("UNAUTHORIZED");
          }
          if (!retryResponse.ok) {
            throw new Error(`HTTP error! status: ${retryResponse.status}`);
          }
          return retryResponse;
        }
      }
      throw new Error("UNAUTHORIZED");
    }

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return response;
  }

  async login(username?: string | undefined, password?: string): Promise<{ ok: boolean }> {
    const response = await this._fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });

    // 存储cookie到AsyncStorage
    const cookies = response.headers.get("Set-Cookie");
    if (cookies) {
      await AsyncStorage.setItem("authCookies", cookies);
    }

    return response.json();
  }

  async logout(): Promise<{ ok: boolean }> {
    const response = await this._fetch("/api/logout", {
      method: "POST",
    });
    await AsyncStorage.setItem("authCookies", '');
    return response.json();
  }

  async getServerConfig(): Promise<ServerConfig> {
    const response = await this._fetch("/api/server-config");
    return response.json();
  }

  async getFavorites(key?: string): Promise<Record<string, Favorite> | Favorite | null> {
    const url = key ? `/api/favorites?key=${encodeURIComponent(key)}` : "/api/favorites";
    const response = await this._fetch(url);
    return response.json();
  }

  async addFavorite(key: string, favorite: Omit<Favorite, "save_time">): Promise<{ success: boolean }> {
    const response = await this._fetch("/api/favorites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, favorite }),
    });
    return response.json();
  }

  async deleteFavorite(key?: string): Promise<{ success: boolean }> {
    const url = key ? `/api/favorites?key=${encodeURIComponent(key)}` : "/api/favorites";
    const response = await this._fetch(url, { method: "DELETE" });
    return response.json();
  }

  async getPlayRecords(): Promise<Record<string, PlayRecord>> {
    const response = await this._fetch("/api/playrecords");
    return response.json();
  }

  async savePlayRecord(key: string, record: Omit<PlayRecord, "save_time">): Promise<{ success: boolean }> {
    const response = await this._fetch("/api/playrecords", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, record }),
    });
    return response.json();
  }

  async deletePlayRecord(key?: string): Promise<{ success: boolean }> {
    const url = key ? `/api/playrecords?key=${encodeURIComponent(key)}` : "/api/playrecords";
    const response = await this._fetch(url, { method: "DELETE" });
    return response.json();
  }

  async getSearchHistory(): Promise<string[]> {
    const response = await this._fetch("/api/searchhistory");
    return response.json();
  }

  async addSearchHistory(keyword: string): Promise<string[]> {
    const response = await this._fetch("/api/searchhistory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword }),
    });
    return response.json();
  }

  async deleteSearchHistory(keyword?: string): Promise<{ success: boolean }> {
    const url = keyword ? `/api/searchhistory?keyword=${keyword}` : "/api/searchhistory";
    const response = await this._fetch(url, { method: "DELETE" });
    return response.json();
  }

  getImageProxyUrl(imageUrl: string): string {
    return `${this.baseURL}/api/image-proxy?url=${encodeURIComponent(imageUrl)}`;
  }

  async getDoubanData(
    type: "movie" | "tv",
    tag: string,
    pageSize: number = 16,
    pageStart: number = 0
  ): Promise<DoubanResponse> {
    const url = `/api/douban?type=${type}&tag=${encodeURIComponent(tag)}&pageSize=${pageSize}&pageStart=${pageStart}`;
    const response = await this._fetch(url);
    return response.json();
  }

  async searchVideos(query: string, signal?: AbortSignal): Promise<{ results: SearchResult[] }> {
    const url = `/api/search?q=${encodeURIComponent(query)}`;
    const response = await this._fetch(url, signal ? { signal } : {});
    const data = await response.json();
    const list = extractList(data, ["results", "list", "data", "items"]);
    const results = list
      .map(normalizeSearchItem)
      .filter((item): item is SearchResult => !!item);
    return { results };
  }

  /**
   * 单源检索。
   *
   * @param exact 是否只保留标题与关键词完全一致的结果。
   *   详情页「跨源找同一部片」需要严格匹配（true，历史行为）；
   *   搜索页需要保留所有相关结果（false），否则「庆余年 第二季」这类
   *   带副标题的条目会被整体过滤掉 —— 这是旧版搜索「明明有却搜不到」的根因之一。
   */
  async searchVideo(
    query: string,
    resourceId: string,
    signal?: AbortSignal,
    exact = true,
  ): Promise<{ results: SearchResult[] }> {
    const url = `/api/search/one?q=${encodeURIComponent(query)}&resourceId=${encodeURIComponent(resourceId)}`;
    const response = await this._fetch(url, signal ? { signal } : {});
    const data = await response.json();
    const list = extractList(data, ["results", "list", "data", "items"]);
    const results = list
      .map(normalizeSearchItem)
      .filter((item): item is SearchResult => !!item);
    return {
      results: exact ? results.filter((item: any) => item.title === query) : results,
    };
  }

  async getResources(signal?: AbortSignal): Promise<ApiSite[]> {
    const url = `/api/search/resources`;
    const response = await this._fetch(url, signal ? { signal } : {});
    const data = await response.json();
    const list = extractList(data, ["resources", "sites", "list", "data", "results"]);
    return list
      .map(normalizeSite)
      .filter((site): site is ApiSite => !!site);
  }

  async getVideoDetail(source: string, id: string): Promise<VideoDetail> {
    const url = `/api/detail?source=${source}&id=${id}`;
    const response = await this._fetch(url);
    return response.json();
  }
}

// 默认实例
export let api = new API();
