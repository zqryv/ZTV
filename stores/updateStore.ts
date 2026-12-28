/**
 * 更新状态存储（v2.8.1 · 国内优先重建版）。
 *
 * 只负责：检查 / 下载 / 安装三步与自动检查循环，状态语义简单明确：
 *  - 自有 Pages 的 update.json 给出版本号 + 构建指纹 + 安装包直链；
 *  - 同版本号下 buildId 不同即视为有新构建，可立即更新；
 *  - 用户可在设置页开关自动检查；手动「立即检查」强制刷新缓存。
 */
import { create } from "zustand";
import { AppState, AppStateStatus, Linking, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Toast from "react-native-toast-message";
import updateService, { VersionInfo } from "../services/updateService";
import {
  APP_DISPLAY_VERSION,
  UPDATE_CONFIG,
  UpdateTarget,
  getAcceleratedBrowserDownloadUrl,
  normalizeAppVersion,
} from "../constants/UpdateConfig";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("UpdateStore");

const STORAGE_KEYS = {
  LAST_CHECK_TIME: "update_last_check_time",
  SKIP_VERSION: "update_skip_version",
  NOTIFIED_BUILD: "update_notified_build",
  AUTO_CHECK: "update_auto_check_enabled",
};

/** 供设置页统一保存编排落盘「自动检查更新」开关 */
export const AUTO_CHECK_STORAGE_KEY = STORAGE_KEYS.AUTO_CHECK;

interface UpdateState {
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
  downloadStatusText: string;
  downloadedPath: string | null;
  error: string | null;
  lastCheckTime: number;
  skipVersion: string | null;
  showUpdateModal: boolean;
  isLatestVersion: boolean;
  currentBuildId: string;
  remoteBuildId: string;
  remoteBuiltAt: string;
  notifiedBuildId: string | null;
  assetSize: number;
  assetSha256: string;
  diagnostics: string[];
  cancelled: boolean;
  initialized: boolean;
  lastKnownVersion: string;
  autoCheckEnabled: boolean;

  checkForUpdate: (silent?: boolean) => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => void;
  installUpdate: () => Promise<void>;
  refreshDiagnostics: () => void;
  openReleasePage: () => Promise<void>;
  openBrowserDownload: () => Promise<void>;
  setShowUpdateModal: (show: boolean) => void;
  skipThisVersion: () => Promise<void>;
  setAutoCheckEnabled: (enabled: boolean) => Promise<void>;
  reset: () => void;
}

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
  downloadStatusText: "",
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
  assetSha256: "",
  diagnostics: [],
  cancelled: false,
  initialized: false,
  lastKnownVersion: "",
  autoCheckEnabled: UPDATE_CONFIG.AUTO_CHECK,

  checkForUpdate: async (silent = false) => {
    if (get().checking) return;
    set({ checking: true, error: null, isLatestVersion: false, diagnostics: [] });
    const addDiag = (line: string) =>
      set({ diagnostics: [...get().diagnostics.slice(-7), line] });

    try {
      const [skipVersion, notifiedBuildId] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEYS.SKIP_VERSION),
        AsyncStorage.getItem(STORAGE_KEYS.NOTIFIED_BUILD),
      ]);
      // 静默检查复用 5 分钟缓存；手动点「立即检查」强制走网络
      const info: VersionInfo = await updateService.checkVersion(!silent);
      const versionLabel = normalizeAppVersion(info.version) || APP_DISPLAY_VERSION;
      const updateAvailable = updateService.isUpdateAvailable(versionLabel, info.buildId);
      const updateKey = info.buildId || versionLabel;
      const skipped = skipVersion === versionLabel || skipVersion === updateKey;
      const alreadyNotified = !!notifiedBuildId && notifiedBuildId === updateKey;
      const shouldShow = updateAvailable && !skipped && (!silent || !alreadyNotified);
      const now = Date.now();

      addDiag(`检查成功：v${versionLabel} · 构建 ${info.buildId.slice(0, 8) || "未知"} · 来源 ${info.source}`);
      set({
        remoteVersion: versionLabel,
        remoteBuildId: info.buildId,
        remoteBuiltAt: info.builtAt,
        downloadUrl: info.downloadUrl,
        releasePageUrl: info.releasePageUrl,
        assetName: info.assetName,
        assetSize: info.assetSize,
        assetSha256: info.assetSha256,
        releaseNotes: info.releaseNotes,
        target: info.target,
        inAppInstall: info.inAppInstall && Platform.OS !== "web",
        updateAvailable,
        skipVersion,
        lastCheckTime: now,
        lastKnownVersion: versionLabel,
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
          text2: `当前版本 v${versionLabel} 已是最新版本`,
          visibilityTime: 2500,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "检查更新失败";
      addDiag(`检查失败：${message}`);
      const snapshot = await updateService.getCachedVersionInfo().catch(() => null);
      const snapshotVersion = snapshot?.version ? normalizeAppVersion(snapshot.version) : "";
      set({
        error: message,
        updateAvailable: false,
        isLatestVersion: false,
        lastKnownVersion: snapshotVersion || get().lastKnownVersion,
        remoteVersion: snapshotVersion || get().remoteVersion,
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
      assetSize,
      assetSha256,
      updateAvailable,
    } = get();

    if (!inAppInstall) {
      await get().openReleasePage();
      return;
    }
    if (!downloadUrl) {
      set({ error: "下载地址无效，请前往 Release 页面下载" });
      await get().openReleasePage().catch(() => undefined);
      return;
    }
    if (get().downloading) return;

    let lastPercent = 0;
    try {
      updateService.setExpectedAssetBytes(assetSize);
      updateService.setExpectedAssetSha256(assetSha256);
      set({
        downloading: true,
        cancelled: false,
        error: null,
        downloadProgress: 0,
        downloadStatusText: `正在从国内高速节点下载 v${remoteVersion || APP_DISPLAY_VERSION}…`,
      });
      const fileName = updateService.getLocalAssetName(
        assetName || `ZTV-v${remoteVersion}.apk`,
        remoteBuildId,
      );
      const candidateUrls = updateService.dedupeUrls([
        downloadUrl,
        ...UPDATE_CONFIG.getDownloadUrls(
          assetName || `ZTV-v${remoteVersion}.apk`,
          `v${remoteVersion || APP_DISPLAY_VERSION}`,
        ),
      ]);
      const path = await updateService.downloadRelease(
        downloadUrl,
        fileName,
        (progress) => {
          const next = Math.max(lastPercent, Math.min(100, progress));
          lastPercent = next;
          set({
            downloadProgress: next,
            downloadStatusText:
              next >= 100 ? "安装包下载完成，正在校验…" : "正在从国内高速节点下载安装包…",
          });
        },
        candidateUrls,
        assetSha256,
      );
      set({
        downloadedPath: path,
        downloading: false,
        downloadProgress: 100,
        cancelled: false,
        downloadStatusText: "安装包下载完成",
      });
      // 下载完成后直接调起系统安装
      await get().installUpdate();
    } catch (error) {
      const message = error instanceof Error ? error.message : "下载失败";
      if (/已取消/.test(message)) {
        set({ downloading: false, cancelled: true, error: null, downloadStatusText: "已取消下载" });
        return;
      }
      set({
        downloading: false,
        cancelled: false,
        error: message,
        downloadStatusText: updateAvailable ? "下载未完成，可重试或点「浏览器下载」" : "",
        diagnostics: [...get().diagnostics.slice(-7), `下载失败：${message}（${releasePageUrl || "无兜底页"}）`],
      });
    }
  },

  cancelDownload: () => {
    updateService.cancelDownload();
    set({ downloading: false, cancelled: true, error: null, downloadStatusText: "已取消下载" });
  },

  installUpdate: async () => {
    const { downloadedPath, inAppInstall, assetSha256 } = get();
    if (!downloadedPath) {
      set({ error: "安装文件不存在" });
      return;
    }
    if (!inAppInstall) {
      await get().openReleasePage();
      return;
    }
    try {
      set({ downloadStatusText: "正在二次校验并调起系统安装…", error: null });
      await updateService.installApk(downloadedPath, assetSha256 || undefined);
      set({ showUpdateModal: false, error: null, downloadStatusText: "已调起系统安装" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "安装失败";
      set({ error: `${message}，可前往浏览器下载` });
      Toast.show({ type: "error", text1: "安装失败", text2: "请允许未知来源安装或使用浏览器下载" });
    }
  },

  refreshDiagnostics: () => set({ diagnostics: [...get().diagnostics] }),

  openReleasePage: async () => {
    const { releasePageUrl, downloadUrl } = get();
    try {
      await updateService.openReleasePage(releasePageUrl || downloadUrl);
    } catch (error) {
      set({ error: error instanceof Error ? error.message : "无法打开下载页面" });
    }
  },

  openBrowserDownload: async () => {
    const { downloadUrl } = get();
    const accelerated = getAcceleratedBrowserDownloadUrl(downloadUrl);
    if (accelerated) {
      try {
        await Linking.openURL(accelerated);
        return;
      } catch (error) {
        logger.warn("打开国内加速直链失败，回退 Release 页面", error);
      }
    }
    await get().openReleasePage();
  },

  setShowUpdateModal: (show) => set({ showUpdateModal: show }),

  skipThisVersion: async () => {
    const { remoteVersion, remoteBuildId } = get();
    if (!remoteVersion) return;
    const key = remoteBuildId || remoteVersion;
    await AsyncStorage.setItem(STORAGE_KEYS.SKIP_VERSION, key);
    set({ skipVersion: key, showUpdateModal: false });
  },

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
      error: null,
      cancelled: false,
      showUpdateModal: false,
      isLatestVersion: false,
      remoteBuildId: "",
      remoteBuiltAt: "",
      assetSha256: "",
      downloadStatusText: "",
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
    const autoCheckEnabled = autoCheckRaw === null ? UPDATE_CONFIG.AUTO_CHECK : autoCheckRaw === "1";
    useUpdateStore.setState({
      lastCheckTime: lastCheckTime ? parseInt(lastCheckTime, 10) : 0,
      skipVersion: skipVersion || null,
      notifiedBuildId: notifiedBuildId || null,
      lastKnownVersion: snapshot?.version ? normalizeAppVersion(snapshot.version) : "",
      autoCheckEnabled,
      initialized: true,
    });
  } catch (error) {
    logger.error("初始化更新存储失败:", error);
    useUpdateStore.setState({ initialized: true });
  }
};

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
