/**
 * 去广告设置 store（v2.7.0）。
 *
 * 只做三件事：
 *   1. 持久化「是否开启去广告」这一项（AsyncStorage，键独立，不动其它设置）；
 *   2. 记录最近一次过滤的统计，供播放界面顶部显示「已跳过 N 段广告」；
 *   3. 对外暴露 toggle，供遥控器 / 触摸点击的按钮调用。
 *
 * 单独建 store 而不是塞进 settingsStore：去广告是播放域的能力，生命周期跟随
 * 播放页；独立 store 可以避免设置页与播放页互相触发多余的重渲染。
 */
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Logger from '@/utils/Logger';
import type { AdFilterStats } from '@/services/hlsAdFilter';
import { EMPTY_STATS } from '@/services/hlsAdFilter';

const logger = Logger.withTag('AdBlockStore');

const STORAGE_KEY = 'mytv_ad_block_enabled';

interface AdBlockState {
  /** 去广告开关是否开启（持久化） */
  enabled: boolean;
  /** 是否已从磁盘读取过，避免首帧闪烁 / 重复读写 */
  hydrated: boolean;
  /** 最近一集过滤的统计 */
  lastStats: AdFilterStats;
  /** 本轮是否真的改写了播放列表（未改写说明该源无广告或去广告失败） */
  lastApplied: boolean;
  /** 正在为哪一集做准备（用于按钮上的忙碌态） */
  preparing: boolean;

  hydrate: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  toggle: () => Promise<void>;
  setStats: (stats: AdFilterStats, applied: boolean) => void;
  setPreparing: (preparing: boolean) => void;
  resetStats: () => void;
}

export const useAdBlockStore = create<AdBlockState>((set, get) => ({
  enabled: true, // 默认开启：用户装这个 App 就是为了干净地看片
  hydrated: false,
  lastStats: { ...EMPTY_STATS },
  lastApplied: false,
  preparing: false,

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      // 只有明确存过 "0" 才关闭；首次安装默认开启
      const enabled = raw === null ? true : raw === '1';
      set({ enabled, hydrated: true });
      logger.info(`[AdBlock] hydrated, enabled=${enabled}`);
    } catch (error) {
      logger.info(`[AdBlock] hydrate failed: ${String(error)}`);
      set({ hydrated: true });
    }
  },

  setEnabled: async (enabled) => {
    set({ enabled });
    try {
      await AsyncStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
      logger.info(`[AdBlock] enabled -> ${enabled}`);
    } catch (error) {
      logger.info(`[AdBlock] persist failed: ${String(error)}`);
    }
  },

  toggle: async () => {
    const next = !get().enabled;
    await get().setEnabled(next);
  },

  setStats: (stats, applied) => set({ lastStats: stats, lastApplied: applied }),
  setPreparing: (preparing) => set({ preparing }),
  resetStats: () => set({ lastStats: { ...EMPTY_STATS }, lastApplied: false }),
}));

export default useAdBlockStore;
