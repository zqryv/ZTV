import { create } from "zustand";
import { LiveSourcesManager, SettingsManager } from "@/services/storage";
import {
  LiveSourcesConfig,
  LiveSourceSlot,
  M3uSource,
  getBoundSource,
  normalizeLiveSourcesConfig,
} from "@/constants/LiveSources";
import { api, ServerConfig } from "@/services/api";
import { storageConfig } from "@/services/storageConfig";
import { saveVideoCacheConfig } from "@/services/videoCache";
import { useVideoCacheStore } from "@/stores/videoCacheStore";
import { AUTO_CHECK_STORAGE_KEY, useUpdateStore } from "@/stores/updateStore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Logger from "@/utils/Logger";

const logger = Logger.withTag('SettingsStore');

// 模块级引用：当前正在进行的 fetchServerConfig Promise。
// 供 authStore.checkLoginStatus 直接 await，避免用固定超时轮询导致冷启动误判。
let serverConfigPromise: Promise<void> | null = null;

/**
 * 获取当前正在进行的 fetchServerConfig Promise（若没有则返回 null）。
 * 调用方可 await 它以确保 serverConfig 已就绪，而不是用固定超时轮询。
 */
export function getServerConfigPromise(): Promise<void> | null {
  return serverConfigPromise;
}

interface SettingsState {
  apiBaseUrl: string;
  m3uUrl: string;
  remoteInputEnabled: boolean;
  videoSource: {
    enabledAll: boolean;
    sources: {
      [key: string]: boolean;
    };
  };
  isModalVisible: boolean;
  serverConfig: ServerConfig | null;
  isLoadingServerConfig: boolean;
  // 多直播源
  liveSources: M3uSource[];
  liveBindings: Record<LiveSourceSlot, string | null>;
  loadLiveSources: () => Promise<LiveSourcesConfig>;
  addLiveSource: (name: string, url: string) => Promise<LiveSourcesConfig>;
  updateLiveSource: (id: string, patch: Partial<Pick<M3uSource, "name" | "url">>) => Promise<LiveSourcesConfig>;
  removeLiveSource: (id: string) => Promise<LiveSourcesConfig>;
  restoreBuiltinLiveSources: () => Promise<LiveSourcesConfig>;
  bindLiveSource: (slot: LiveSourceSlot, sourceId: string | null) => Promise<LiveSourcesConfig>;
  getSourceForSlot: (slot: LiveSourceSlot) => M3uSource | null;
  loadSettings: () => Promise<void>;
  fetchServerConfig: () => Promise<void>;
  setApiBaseUrl: (url: string) => void;
  setM3uUrl: (url: string) => void;
  setRemoteInputEnabled: (enabled: boolean) => void;
  saveSettings: () => Promise<void>;
  setVideoSource: (config: { enabledAll: boolean; sources: { [key: string]: boolean } }) => void;
  showModal: () => void;
  hideModal: () => void;
}

/**
 * 归一化 API 地址：把用户输入的地址整理为可直接请求的 baseURL。
 *
 * - 全新设置的默认预填 `https://`（以及 `http://`、空白）视为「尚未配置」，保存为空串，
 *   绝不能被去尾斜杠逻辑拆成 `https:/` 再拼成 `https://https:/`；
 * - 去掉末尾多余斜杠时只处理主机后的路径，不动协议本身的 `://`；
 * - 裸 IP / 带端口 / 域名按原规则自动补协议（IP 与端口用 http，域名用 https）。
 */
export function normalizeApiBaseUrl(raw: string): string {
  let value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^https?:\s*\/?\s*\/?$/i.test(value) || /^https?:$/i.test(value)) return "";

  if (!/^https?:\/\//i.test(value)) {
    const hostPart = value.split("/")[0];
    const isIpAddress = /^((\d{1,3}\.){3}\d{1,3})(:\d+)?$/.test(hostPart);
    const hasPort = /:\d+/.test(hostPart);
    value = (isIpAddress || hasPort ? "http://" : "https://") + value;
  }

  // 仅裁剪协议之后路径的尾斜杠，例如 https://example.com/api/ -> https://example.com/api
  const schemeEnd = value.indexOf("://") + 3;
  const scheme = value.slice(0, schemeEnd);
  const rest = value.slice(schemeEnd).replace(/\/+$/, "");
  if (!rest) return "";
  return `${scheme}${rest}`;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  // 全新设置默认预填 https://（仅作为输入框初始值，不强制回写）
  apiBaseUrl: "https://",
  m3uUrl: "",
  remoteInputEnabled: false,
  isModalVisible: false,
  serverConfig: null,
  isLoadingServerConfig: false,
  liveSources: [],
  liveBindings: { tv: null, mtv: null },
  videoSource: {
    enabledAll: true,
    sources: {},
  },

  loadLiveSources: async () => {
    const config = await LiveSourcesManager.get();
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  addLiveSource: async (name, url) => {
    const config = await LiveSourcesManager.add(name, url);
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  updateLiveSource: async (id, patch) => {
    const config = await LiveSourcesManager.update(id, patch);
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  removeLiveSource: async (id) => {
    const config = await LiveSourcesManager.remove(id);
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  restoreBuiltinLiveSources: async () => {
    const config = await LiveSourcesManager.restoreBuiltin();
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  bindLiveSource: async (slot, sourceId) => {
    const config = await LiveSourcesManager.bind(slot, sourceId);
    set({ liveSources: config.sources, liveBindings: config.bindings });
    return config;
  },
  getSourceForSlot: (slot) => {
    const { liveSources, liveBindings } = get();
    return getBoundSource(
      { version: 1, sources: liveSources, bindings: liveBindings },
      slot
    );
  },

  loadSettings: async () => {
    const settings = await SettingsManager.get();
    // 加载多直播源：合并内置精选源与用户自定义源
    await get().loadLiveSources();
    set({
      apiBaseUrl: settings.apiBaseUrl,
      m3uUrl: settings.m3uUrl,
      remoteInputEnabled: settings.remoteInputEnabled || false,
      videoSource: settings.videoSource || {
        enabledAll: true,
        sources: {},
      },
    });
    const normalized = normalizeApiBaseUrl(settings.apiBaseUrl);
    if (normalized) {
      api.setBaseUrl(normalized);
      await get().fetchServerConfig();
    } else {
      api.setBaseUrl("");
    }
  },
  fetchServerConfig: () => {
    const p = (async () => {
      set({ isLoadingServerConfig: true });
      try {
        const config = await api.getServerConfig();
        if (config) {
          storageConfig.setStorageType(config.StorageType);
          set({ serverConfig: config });
        }
      } catch (error) {
        set({ serverConfig: null });
        logger.error("Failed to fetch server config:", error);
      } finally {
        set({ isLoadingServerConfig: false });
      }
    })();
    serverConfigPromise = p;
    return p;
  },
  setApiBaseUrl: (url) => set({ apiBaseUrl: url }),
  setM3uUrl: (url) => set({ m3uUrl: url }),
  setRemoteInputEnabled: (enabled) => set({ remoteInputEnabled: enabled }),
  setVideoSource: (config) => set({ videoSource: config }),
  /**
   * 统一保存入口（对齐 OrionTV v1.3.14 的保存范式，并覆盖 ZTV 扩展配置）：
   *  - 基础设置 apiBaseUrl / m3uUrl / remoteInputEnabled / videoSource → SettingsManager；
   *  - 多直播源与入口绑定 → LiveSourcesManager；
   *  - 视频缓存开关 / 预加载 / 容量上限 → videoCache 配置；
   *  - 自动检查更新开关 → 更新配置；
   *  - 写后回读校验，确认每一项真正持久生效后再刷新运行时服务。
   */
  saveSettings: async () => {
    const {
      apiBaseUrl,
      m3uUrl,
      remoteInputEnabled,
      videoSource,
      liveSources,
      liveBindings,
    } = get();
    const currentSettings = await SettingsManager.get();
    const currentApiBaseUrl = normalizeApiBaseUrl(currentSettings.apiBaseUrl);
    const processedApiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);

    await SettingsManager.save({
      apiBaseUrl: processedApiBaseUrl,
      m3uUrl,
      remoteInputEnabled,
      videoSource,
    });
    const expectedLive = normalizeLiveSourcesConfig({
      version: 1,
      sources: liveSources,
      bindings: liveBindings,
    });
    await LiveSourcesManager.save(expectedLive);

    // 仅在水合完成后回写，避免启动瞬间用 store 默认值覆盖用户已持久的配置
    const cache = useVideoCacheStore.getState();
    if (cache.hydrated) {
      await saveVideoCacheConfig({
        enabled: cache.enabled,
        preloadNext: cache.preloadNext,
        quotaMB: cache.quotaMB,
      });
    }
    const updateState = useUpdateStore.getState();
    if (updateState.initialized) {
      await AsyncStorage.setItem(
        AUTO_CHECK_STORAGE_KEY,
        updateState.autoCheckEnabled ? "1" : "0",
      );
    }

    // 回读校验：任何一项落盘失败都明确抛出，不给出虚假的「保存成功」
    const persisted = await SettingsManager.get();
    if (
      persisted.apiBaseUrl !== processedApiBaseUrl ||
      persisted.m3uUrl !== m3uUrl ||
      persisted.remoteInputEnabled !== remoteInputEnabled ||
      JSON.stringify(persisted.videoSource) !== JSON.stringify(videoSource)
    ) {
      throw new Error("设置写入校验失败，请重试");
    }
    const persistedLive = await LiveSourcesManager.get();
    if (JSON.stringify(persistedLive.sources) !== JSON.stringify(expectedLive.sources)) {
      throw new Error("视频源写入校验失败，请重试");
    }

    if (currentApiBaseUrl !== processedApiBaseUrl) {
      await AsyncStorage.setItem('authCookies', '');
    }
    api.setBaseUrl(processedApiBaseUrl);
    // Also update the URL in the state so the input field shows the processed URL
    set({ isModalVisible: false, apiBaseUrl: processedApiBaseUrl });
    if (processedApiBaseUrl) {
      await get().fetchServerConfig();
    }
  },
  showModal: () => set({ isModalVisible: true }),
  hideModal: () => set({ isModalVisible: false }),
}));
