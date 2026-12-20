import { create } from "zustand";
import { AppState, AppStateStatus } from "react-native";
import updateService from "../services/updateService";
import { UPDATE_CONFIG, UpdateTarget } from "../constants/UpdateConfig";
import type { DeltaDownloadStats } from "../services/updateDownloader";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Toast from "react-native-toast-message";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("UpdateStore");

interface UpdateState {
  // 状态
  updateAvailable: boolean;
  currentVersion: string;
  remoteVersion: string;
  downloadUrl: string;
  releasePageUrl: string;
  assetName: string;
  releaseNotes: string;
  target: UpdateTarget;
  inAppInstall: boolean;
  downloading: boolean;
  checking: boolean;
  downloadProgress: number;
  downloadedPath: string | null;
  error: string | null;
  lastCheckTime: number;
  skipVersion: string | null;
  showUpdateModal: boolean;
  isLatestVersion: boolean;
  /** 本机安装包的构建指纹（旧包为空） */
  currentBuildId: string;
  /** 远端构建指纹：版本号不变时靠它识别更新 */
  remoteBuildId: string;
  /** 远端构建时间，仅用于展示 */
  remoteBuiltAt: string;
  /** 已提示过的构建：同一构建只自动弹一次，避免每次启动都打扰 */
  notifiedBuildId: string | null;
  /** 安装包体积（字节），未知为 0 */
  assetSize: number;
  /** 最近一次增量下载统计（v2.8.1）：复用/下载字节数，用于展示节省的流量 */
  deltaInfo: DeltaDownloadStats | null;
  /** 用户是否主动取消过本轮下载（用于区分「取消」与「失败」的文案） */
  cancelled: boolean;
  /** AsyncStorage 中的上次检查时间是否已读入，避免启动时用 0 触发一次无效检查 */
  initialized: boolean;
  /** 上次成功检查到的远端版本（本次检查失败时用于兜底展示） */
  lastKnownVersion: string;
  /**
   * 用户是否开启「自动检查更新」（v2.8.1 新增）。
   *
   * 旧实现把「要不要自动检查」写死在 `UPDATE_CONFIG.AUTO_CHECK` 常量里，
   * 用户既看不到也关不掉；而电视常年不关机，静默检查一旦出问题就只能靠
   * 卸载重装来停。现在它是可持久化的用户偏好，设置页有明确开关。
   */
  autoCheckEnabled: boolean;

  // 操作
  checkForUpdate: (silent?: boolean) => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => void;
  installUpdate: () => Promise<void>;
  openReleasePage: () => Promise<void>;
  setShowUpdateModal: (show: boolean) => void;
  skipThisVersion: () => Promise<void>;
  /** 打开 / 关闭自动检查，并同步启停常驻自动更新循环 */
  setAutoCheckEnabled: (enabled: boolean) => Promise<void>;
  reset: () => void;
}

const STORAGE_KEYS = {
  LAST_CHECK_TIME: "update_last_check_time",
  SKIP_VERSION: "update_skip_version",
  /** 已提示过的构建指纹 */
  NOTIFIED_BUILD: "update_notified_build",
  /** 自动检查开关（"0" / "1"，缺省时按 UPDATE_CONFIG.AUTO_CHECK 兜底） */
  AUTO_CHECK: "update_auto_check_enabled",
};

export const useUpdateStore = create<UpdateState>((set, get) => ({
  updateAvailable: false,
  currentVersion: updateService.getCurrentVersion(),
  remoteVersion: "",
  downloadUrl: "",
  releasePageUrl: "",
  assetName: "",
  releaseNotes: "",
  target: "android",
  inAppInstall: false,
  downloading: false,
  checking: false,
  downloadProgress: 0,
  downloadedPath: null,
  error: null,
  lastCheckTime: 0,
  skipVersion: null,
  showUpdateModal: false,
  isLatestVersion: false,
  currentBuildId: updateService.getCurrentBuildId(),
  remoteBuildId: "",
  remoteBuiltAt: "",
  notifiedBuildId: null,
  assetSize: 0,
  deltaInfo: null,
  cancelled: false,
  initialized: false,
  lastKnownVersion: "",
  autoCheckEnabled: UPDATE_CONFIG.AUTO_CHECK,

  checkForUpdate: async (silent = false) => {
    if (get().checking) return;
    set({ checking: true, error: null, isLatestVersion: false });

    try {
      const [skipVersion, notifiedBuildId] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEYS.SKIP_VERSION),
        AsyncStorage.getItem(STORAGE_KEYS.NOTIFIED_BUILD),
      ]);
      // 自动静默检查复用 5 分钟缓存；用户手动点「检查更新」强制走网络
      const info = await updateService.checkVersion(!silent);
      // 版本号相同但构建指纹不同，同样算「有新版本」
      const updateAvailable = updateService.isUpdateAvailable(info.version, info.buildId);
      const now = Date.now();

      // 用于去重的「本次更新标识」：优先构建指纹，缺失时退回版本号，
      // 保证旧包（无 buildId）也不会每次启动都重复提示。
      const updateKey = info.buildId || info.version;
      const skipped = skipVersion === info.version || skipVersion === updateKey;
      const alreadyNotified = !!notifiedBuildId && notifiedBuildId === updateKey;

      // 关键修复：静默检查发现更新时也要弹窗，否则用户永远收不到提示。
      // 但同一构建只自动弹一次（手动检查不受此限制）。
      const shouldShow = updateAvailable && !skipped && (!silent || !alreadyNotified);

      set({
        remoteVersion: info.version,
        remoteBuildId: info.buildId,
        remoteBuiltAt: info.builtAt,
        downloadUrl: info.downloadUrl,
        releasePageUrl: info.releasePageUrl,
        assetName: info.assetName,
        assetSize: info.assetSize,
        releaseNotes: info.releaseNotes,
        target: info.target,
        inAppInstall: info.inAppInstall,
        updateAvailable,
        skipVersion,
        lastCheckTime: now,
        lastKnownVersion: info.version,
        isLatestVersion: !updateAvailable,
        showUpdateModal: shouldShow,
      });

      await AsyncStorage.setItem(STORAGE_KEYS.LAST_CHECK_TIME, now.toString());
      if (shouldShow) {
        await AsyncStorage.setItem(STORAGE_KEYS.NOTIFIED_BUILD, updateKey);
      }

      if (!silent && !updateAvailable) {
        Toast.show({
          type: "success",
          text1: "已是最新版本",
          text2: `当前版本 v${info.version} 已是最新版本`,
          visibilityTime: 2500,
        });
      }
      if (!silent && updateAvailable && skipped) {
        Toast.show({
          type: "info",
          text1: "发现新版本",
          text2: `v${info.version} 已跳过，可在更新弹窗中重新选择`,
          visibilityTime: 2500,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "检查更新失败";
      /**
       * v2.8.1：检查失败时读上次成功快照。
       * 弱网 / GitHub 被限流时，用户至少能看到「上次检查到 vX」，
       * 而不是一片空白 + 一句「检查失败」。
       */
      const snapshot = await updateService.getCachedVersionInfo().catch(() => null);
      set({
        error: message,
        updateAvailable: false,
        isLatestVersion: false,
        lastKnownVersion: snapshot?.version ?? get().lastKnownVersion,
        remoteVersion: snapshot?.version ?? get().remoteVersion,
        releasePageUrl: snapshot?.releasePageUrl ?? get().releasePageUrl,
      });
      if (!silent) {
        Toast.show({ type: "error", text1: "检查更新失败", text2: message });
      }
    } finally {
      set({ checking: false });
    }
  },

  startDownload: async () => {
    const {
      downloadUrl,
      releasePageUrl,
      inAppInstall,
      assetName,
      remoteVersion,
      remoteBuildId,
      target,
      assetSize,
    } = get();

    // 不支持应用内安装的平台（iOS / macOS / Windows / 鸿蒙 NEXT）直接打开浏览器
    if (!inAppInstall) {
      await get().openReleasePage();
      return;
    }

    if (!downloadUrl) {
      set({ error: "下载地址无效，请前往 Release 页面下载" });
      await get().openReleasePage().catch(() => undefined);
      return;
    }

    // 防重入：连点「立即更新」不应并发启动两个下载
    if (get().downloading) return;

    let lastPercent = 0;
    try {
      // 把资产体积交给下载器：分块数、进度百分比与完整性校验都依赖它
      updateService.setExpectedAssetBytes(assetSize);
      set({ downloading: true, cancelled: false, error: null, deltaInfo: null });
      /**
       * 本地文件名必须带构建指纹。同版本覆盖发布时，资产名与下载地址都不变；
       * 若文件名只含版本号，上一轮下载的旧 APK 会被当成「已完成」直接复用，
       * 用户点了更新装的却是旧包 —— 这正是「装了新版界面没变」的根因。
       */
      const fileName = updateService.getLocalAssetName(
        assetName || `ZTV-v${remoteVersion}.apk`,
        remoteBuildId,
      );
      const path = await updateService.downloadRelease(
        downloadUrl,
        fileName,
        (progress) => {
          // 进度只增不减：换源、重试、重算分块都可能让瞬时值回落，
          // 但用户看到的进度条绝不应该倒着走。
          const next = Math.max(lastPercent, Math.min(100, progress));
          lastPercent = next;
          set({ downloadProgress: next });
        },
        UPDATE_CONFIG.getDownloadCandidates(remoteVersion, target),
        // v2.8.1 增量更新上下文：版本号一致时只下载变化的分块
        {
          version: remoteVersion,
          assetName: assetName || `ZTV-v${remoteVersion}.apk`,
          target,
          buildId: remoteBuildId || "",
        },
      );
      const deltaStats =
        (updateService as any).getLastDeltaStats?.() ?? null;
      set({
        downloadedPath: path,
        downloading: false,
        downloadProgress: 100,
        cancelled: false,
        deltaInfo: deltaStats,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "下载失败";
      const wasCancelled = /已取消/.test(message);

      if (wasCancelled) {
        // 用户主动取消不是错误：保留进度，按钮回到「继续下载」
        set({ downloading: false, cancelled: true, error: null });
        return;
      }

      // 失败明细里带着「每个源各因何失败」，相同原因合并计数，避免一长串重复文字
      const failures = updateService.getLastDownloadFailures();
      const counts = new Map<string, number>();
      for (const failure of failures) {
        counts.set(failure.text1, (counts.get(failure.text1) ?? 0) + 1);
      }
      const detail = Array.from(counts.entries())
        .map(([label, count]) => (count > 1 ? `${label}×${count}` : label))
        .join("，");
      set({
        downloading: false,
        // 失败时也不清零：已下分块还在磁盘上，下次点击是续传
        cancelled: false,
        error: detail ? `${message}（${detail}）` : message,
      });
      if (releasePageUrl) {
        logger.warn(`下载失败，可前往 Release 页面: ${releasePageUrl}`);
      }
    }
  },

  /**
   * 取消下载。
   *
   * 只置位取消信号并标记 UI 退出「下载中」，**不清空进度与已下分块**：
   * 下次点「继续下载」是接着下，而不是从 0 重来。
   * 真正的状态收尾由 startDownload 的 finally 负责，避免这里先清零、
   * 下载循环随后又回写进度导致的跳动。
   */
  cancelDownload: () => {
    updateService.cancelDownload();
    set({ downloading: false, cancelled: true, error: null });
  },

  installUpdate: async () => {
    const { downloadedPath, inAppInstall } = get();
    if (!downloadedPath) {
      set({ error: "安装文件不存在" });
      return;
    }
    if (!inAppInstall) {
      await get().openReleasePage();
      return;
    }
    try {
      await updateService.installApk(downloadedPath);
      set({ showUpdateModal: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "安装失败";
      set({ error: `${message}，可前往 Release 页面手动下载` });
      Toast.show({ type: "error", text1: "安装失败", text2: "请允许未知来源安装或使用浏览器下载" });
    }
  },

  openReleasePage: async () => {
    const { releasePageUrl, downloadUrl } = get();
    try {
      await updateService.openReleasePage(releasePageUrl || downloadUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : "无法打开下载页面";
      set({ error: message });
    }
  },

  setShowUpdateModal: (show) => set({ showUpdateModal: show }),

  skipThisVersion: async () => {
    const { remoteVersion, remoteBuildId } = get();
    if (!remoteVersion) return;
    // 跳过「这一个构建」，而不是跳过整个版本号：
    // 后续同一版本号的新构建仍会正常提示。
    const key = remoteBuildId || remoteVersion;
    await AsyncStorage.setItem(STORAGE_KEYS.SKIP_VERSION, key);
    set({ skipVersion: key, showUpdateModal: false });
  },

  /**
   * 开关自动检查更新。
   *
   * 三个动作必须同时发生，缺一个用户就会觉得「开关没生效」：
   *   1) 立刻改内存态 —— UI 马上翻转，不等磁盘；
   *   2) 写 AsyncStorage —— 重启后仍然是用户的选择；
   *   3) 启停常驻定时器 —— 关掉后不再有后台网络请求，
   *      打开后立即补一次检查（否则用户要等 12 小时才看到效果）。
   */
  setAutoCheckEnabled: async (enabled: boolean) => {
    set({ autoCheckEnabled: enabled });
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.AUTO_CHECK, enabled ? "1" : "0");
    } catch (error) {
      logger.warn("保存自动检查开关失败:", error);
    }

    if (!enabled) {
      stopAutoUpdateLoop();
      return;
    }

    startAutoUpdateLoop();
    // 打开开关即视为「用户希望现在就知道有没有更新」，超过间隔就补检一次
    const { checking, lastCheckTime } = get();
    if (!checking && Date.now() - lastCheckTime > UPDATE_CONFIG.CHECK_INTERVAL) {
      void get().checkForUpdate(true);
    }
  },

  reset: () =>
    set({
      downloading: false,
      checking: false,
      downloadProgress: 0,
      downloadedPath: null,
      deltaInfo: null,
      error: null,
      cancelled: false,
      showUpdateModal: false,
      isLatestVersion: false,
      remoteBuildId: "",
      remoteBuiltAt: "",
    }),
}));

export const initUpdateStore = async () => {
  try {
    const [lastCheckTime, skipVersion, notifiedBuildId, autoCheckRaw] = await Promise.all([
      AsyncStorage.getItem(STORAGE_KEYS.LAST_CHECK_TIME),
      AsyncStorage.getItem(STORAGE_KEYS.SKIP_VERSION),
      AsyncStorage.getItem(STORAGE_KEYS.NOTIFIED_BUILD),
      AsyncStorage.getItem(STORAGE_KEYS.AUTO_CHECK),
    ]);
    const snapshot = await updateService.getCachedVersionInfo().catch(() => null);
    // 只有明确存过 "0" 才算用户关掉了；没存过（新装 / 升级）沿用默认值
    const autoCheckEnabled = autoCheckRaw === null ? UPDATE_CONFIG.AUTO_CHECK : autoCheckRaw === "1";
    useUpdateStore.setState({
      lastCheckTime: lastCheckTime ? parseInt(lastCheckTime, 10) : 0,
      skipVersion: skipVersion || null,
      notifiedBuildId: notifiedBuildId || null,
      lastKnownVersion: snapshot?.version ?? "",
      autoCheckEnabled,
      initialized: true,
    });
  } catch (error) {
    logger.error("初始化更新存储失败:", error);
    // 即使读取失败也要放行自动检查，避免用户永远看不到更新
    useUpdateStore.setState({ initialized: true });
  }
};

/**
 * 自动更新循环（v2.8.1 新增）。
 *
 * 旧实现只在冷启动时判断一次 `lastCheckTime`：电视常年不关机，
 * App 一直活着就再也不会检查更新 —— 用户看到的是「自动更新失效」。
 * 这里补两条路径：
 *  1) 常驻定时器：每 CHECK_INTERVAL 静默检查一次；
 *  2) 回前台补检：从后台恢复时若已超过间隔，立即补一次。
 * 两条路径都走 `checkForUpdate(true)`，失败只记录不打扰。
 *
 * v2.8.1 补充：两条路径都先看 `autoCheckEnabled`。用户关了开关还偷偷发请求，
 * 既费流量也会让人觉得「设置项是假的」—— 这是必须守住的行为边界。
 */
let autoLoopStarted = false;
let autoInterval: ReturnType<typeof setInterval> | null = null;
let appStateSub: { remove: () => void } | null = null;

export const startAutoUpdateLoop = (): void => {
  if (autoLoopStarted) return;
  if (!useUpdateStore.getState().autoCheckEnabled) return;
  autoLoopStarted = true;

  const tick = (reason: string) => {
    const { checking, autoCheckEnabled: enabled } = useUpdateStore.getState();
    if (!enabled || checking) return;
    logger.info(`自动检查更新（${reason}）`);
    void useUpdateStore.getState().checkForUpdate(true);
  };

  autoInterval = setInterval(() => tick("定时"), UPDATE_CONFIG.CHECK_INTERVAL);

  appStateSub = AppState.addEventListener("change", (next: AppStateStatus) => {
    if (next !== "active") return;
    const { lastCheckTime, checking, autoCheckEnabled: enabled } = useUpdateStore.getState();
    if (!enabled || checking) return;
    if (Date.now() - lastCheckTime > UPDATE_CONFIG.CHECK_INTERVAL) tick("回到前台");
  });
};

export const stopAutoUpdateLoop = (): void => {
  if (autoInterval) clearInterval(autoInterval);
  autoInterval = null;
  appStateSub?.remove();
  appStateSub = null;
  autoLoopStarted = false;
};
