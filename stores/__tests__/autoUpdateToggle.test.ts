/**
 * 自动更新开关（v2.8.1）。
 *
 * 用户能在设置页把「自动检查更新」关掉，这个开关必须真的有效 —— 否则
 * 就是一个骗人的设置项。下面把三件事钉住：
 *  1) 开关状态落到 AsyncStorage，重启后仍然是用户的选择；
 *  2) 关闭后常驻定时器与回前台补检都不再发请求；
 *  3) 打开后立即补检一次（用户不应等满一个 12 小时的间隔才看到效果）。
 */
const mockStorage = new Map<string, string>();

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async (key: string) => (mockStorage.has(key) ? mockStorage.get(key)! : null)),
  setItem: jest.fn(async (key: string, value: string) => {
    mockStorage.set(key, value);
  }),
  removeItem: jest.fn(async (key: string) => {
    mockStorage.delete(key);
  }),
}));

jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));

jest.mock("expo-file-system", () => ({ documentDirectory: null }));
jest.mock("expo-intent-launcher", () => ({}));

jest.mock("@/constants/BuildInfo", () => ({
  LOCAL_BUILD_INFO: { buildId: "local1111", version: "0.0.0-test", builtAt: "" },
  getLocalBuildId: () => "local1111",
}));

// AppState 变更回调单独收集，便于模拟「回到前台」
const mockAppStateListeners: Array<(state: string) => void> = [];
jest.mock("react-native", () => ({
  AppState: {
    addEventListener: (_type: string, cb: (state: string) => void) => {
      mockAppStateListeners.push(cb);
      return { remove: () => undefined };
    },
  },
  Platform: { OS: "android", isTV: false },
}));

// 把 checkVersion 变成可断言的假函数：统计被调用次数
const mockCheckVersion = jest.fn(async () => ({
  version: "2.8.1",
  buildId: "remotebbb",
  builtAt: "2026-12-12T00:00:00Z",
  downloadUrl: "https://example.com/a.apk",
  releasePageUrl: "https://example.com/r",
  assetName: "ZTV.apk",
  assetSize: 1024,
  releaseNotes: "",
  target: "android" as const,
  inAppInstall: true,
}));

jest.mock("../../services/updateService", () => ({
  __esModule: true,
  default: {
    checkVersion: (...args: unknown[]) => mockCheckVersion(...(args as [])),
    getCurrentVersion: () => "2.8.1",
    getCurrentBuildId: () => "local1111",
    isUpdateAvailable: () => false,
    getCachedVersionInfo: async () => null,
    getLastDownloadFailures: () => [],
    setExpectedAssetBytes: () => undefined,
  },
}));

import {
  useUpdateStore,
  initUpdateStore,
  startAutoUpdateLoop,
  stopAutoUpdateLoop,
} from "../updateStore";
import { UPDATE_CONFIG } from "@/constants/UpdateConfig";

const AUTO_CHECK_KEY = "update_auto_check_enabled";

describe("自动更新开关", () => {
  beforeEach(() => {
    mockStorage.clear();
    mockCheckVersion.mockClear();
    mockAppStateListeners.length = 0;
    stopAutoUpdateLoop();
    useUpdateStore.setState({
      autoCheckEnabled: UPDATE_CONFIG.AUTO_CHECK,
      lastCheckTime: Date.now(),
      checking: false,
      initialized: false,
      error: null,
    });
  });

  afterEach(() => {
    stopAutoUpdateLoop();
    jest.useRealTimers();
  });

  it("默认跟随配置常量（未存过偏好时）", async () => {
    await initUpdateStore();
    expect(useUpdateStore.getState().autoCheckEnabled).toBe(UPDATE_CONFIG.AUTO_CHECK);
  });

  it("关掉后再初始化，读回来仍然是关闭", async () => {
    await useUpdateStore.getState().setAutoCheckEnabled(false);
    expect(mockStorage.get(AUTO_CHECK_KEY)).toBe("0");

    // 模拟重启：把内存态改回默认，再走一次初始化
    useUpdateStore.setState({ autoCheckEnabled: true, initialized: false });
    await initUpdateStore();

    expect(useUpdateStore.getState().autoCheckEnabled).toBe(false);
  });

  it("重新打开后同样会持久化", async () => {
    await useUpdateStore.getState().setAutoCheckEnabled(false);
    await useUpdateStore.getState().setAutoCheckEnabled(true);
    expect(mockStorage.get(AUTO_CHECK_KEY)).toBe("1");

    useUpdateStore.setState({ autoCheckEnabled: false, initialized: false });
    await initUpdateStore();
    expect(useUpdateStore.getState().autoCheckEnabled).toBe(true);
  });

  it("关闭状态下启动循环不会真的启动（不产生后台请求）", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({ autoCheckEnabled: false });

    startAutoUpdateLoop();
    await jest.advanceTimersByTimeAsync(UPDATE_CONFIG.CHECK_INTERVAL + 1000);

    expect(mockCheckVersion).not.toHaveBeenCalled();
  });

  it("开启状态下定时器到点会静默检查", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({ autoCheckEnabled: true, lastCheckTime: Date.now(), checking: false });

    startAutoUpdateLoop();
    await jest.advanceTimersByTimeAsync(UPDATE_CONFIG.CHECK_INTERVAL + 1000);

    expect(mockCheckVersion).toHaveBeenCalled();
    // 自动检查必须是静默的（force=false），否则会弹 Toast 打扰用户
    expect(mockCheckVersion).toHaveBeenCalledWith(false);
  });

  it("运行中把开关关掉，定时器不再触发", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({ autoCheckEnabled: true, lastCheckTime: Date.now(), checking: false });
    startAutoUpdateLoop();

    // 用户点了「关闭」
    await useUpdateStore.getState().setAutoCheckEnabled(false);
    mockCheckVersion.mockClear();

    await jest.advanceTimersByTimeAsync(UPDATE_CONFIG.CHECK_INTERVAL * 3);

    expect(mockCheckVersion).not.toHaveBeenCalled();
  });

  it("关闭状态下回到前台也不补检", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({
      autoCheckEnabled: true,
      lastCheckTime: Date.now(),
      checking: false,
    });
    startAutoUpdateLoop();

    useUpdateStore.setState({ autoCheckEnabled: false, lastCheckTime: 0 });
    mockCheckVersion.mockClear();

    mockAppStateListeners.forEach((cb) => cb("active"));
    await jest.advanceTimersByTimeAsync(100);

    expect(mockCheckVersion).not.toHaveBeenCalled();
  });

  it("重新开启时若已超过间隔，立即补检一次", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({
      autoCheckEnabled: false,
      lastCheckTime: Date.now() - UPDATE_CONFIG.CHECK_INTERVAL - 1000,
      checking: false,
    });

    await useUpdateStore.getState().setAutoCheckEnabled(true);
    await jest.advanceTimersByTimeAsync(50);

    expect(mockCheckVersion).toHaveBeenCalled();
  });

  it("重新开启但刚检查过，不会重复请求", async () => {
    jest.useFakeTimers();
    useUpdateStore.setState({
      autoCheckEnabled: false,
      lastCheckTime: Date.now(),
      checking: false,
    });

    await useUpdateStore.getState().setAutoCheckEnabled(true);
    jest.advanceTimersByTime(50);

    expect(mockCheckVersion).not.toHaveBeenCalled();
  });
});
