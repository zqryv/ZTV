/**
 * 视频缓存设置 store。
 *
 * 持久化「是否启用 / 预加载下一集 / 容量上限」三项配置，并维护缓存用量统计，
 * 供设置页与播放页共享。配置读写与文件清理都委托给 services/videoCache，
 * store 自身不直接操作文件系统，避免与原生 / Web 两套实现耦合。
 */
import { create } from 'zustand';
import {
  VideoCacheConfig,
  clearVideoCache,
  getVideoCacheStats,
  loadVideoCacheConfig,
  pruneVideoCache,
  saveVideoCacheConfig,
} from '@/services/videoCache';

interface VideoCacheState {
  enabled: boolean;
  preloadNext: boolean;
  quotaMB: number;
  hydrated: boolean;
  usageMB: number;
  fileCount: number;
  hydrate: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  setPreloadNext: (preloadNext: boolean) => Promise<void>;
  setQuotaMB: (quotaMB: number) => Promise<void>;
  refreshStats: () => Promise<void>;
  clearAll: () => Promise<void>;
}

const applyConfig = (config: VideoCacheConfig) => ({
  enabled: config.enabled,
  preloadNext: config.preloadNext,
  quotaMB: config.quotaMB,
});

export const useVideoCacheStore = create<VideoCacheState>((set, get) => ({
  enabled: true,
  preloadNext: true,
  quotaMB: 512,
  hydrated: false,
  usageMB: 0,
  fileCount: 0,

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const config = await loadVideoCacheConfig();
      set({ ...applyConfig(config), hydrated: true });
    } catch {
      set({ hydrated: true });
    }
    await get().refreshStats();
  },

  setEnabled: async (enabled) => {
    set({ enabled });
    const config = await saveVideoCacheConfig({ enabled });
    set(applyConfig(config));
  },

  setPreloadNext: async (preloadNext) => {
    set({ preloadNext });
    const config = await saveVideoCacheConfig({ preloadNext });
    set(applyConfig(config));
  },

  setQuotaMB: async (quotaMB) => {
    const config = await saveVideoCacheConfig({ quotaMB });
    set(applyConfig(config));
    await pruneVideoCache(config.quotaMB);
    await get().refreshStats();
  },

  refreshStats: async () => {
    try {
      const stats = await getVideoCacheStats();
      set({ usageMB: stats.usageMB, fileCount: stats.count });
    } catch {
      /* ignore */
    }
  },

  clearAll: async () => {
    try {
      await clearVideoCache();
    } catch {
      /* ignore */
    }
    await get().refreshStats();
  },
}));

export default useVideoCacheStore;
