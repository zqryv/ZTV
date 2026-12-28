/**
 * 全端展示版本号统一为 2.8.1 的单元测试。
 */
import {
  APP_DISPLAY_VERSION,
  getAcceleratedBrowserDownloadUrl,
  normalizeAppVersion,
  UPDATE_CONFIG,
} from "@/constants/UpdateConfig";
import updateService from "@/services/updateService";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

jest.mock("react-native-toast-message", () => ({
  show: jest.fn(),
}));

jest.mock("expo-file-system", () => ({
  documentDirectory: null,
}));

jest.mock("expo-intent-launcher", () => ({}));

describe("版本号统一 2.8.1 与加速直链兜底", () => {
  it("自动发版序号标签 v2.8.1-N 归一后仍为核心版本号 2.8.1", () => {
    expect(normalizeAppVersion("v2.8.1-12")).toBe("2.8.1");
    expect(normalizeAppVersion("v2.8.1")).toBe("2.8.1");
    expect(normalizeAppVersion("2.8.1")).toBe("2.8.1");
    expect(normalizeAppVersion("release-v2.8.1-3")).toBe("2.8.1");
    expect(APP_DISPLAY_VERSION).toBe("2.8.1");
    expect((updateService as any).normalizeVersion("v2.8.1-27")).toBe("2.8.1");
  });

  it("缓存快照里的旧序号后缀版本也不会原样透出", async () => {
    expect(normalizeAppVersion("2.8.1-3")).toBe("2.8.1");
    expect(normalizeAppVersion("")).toBe("");
  });

  it("加速直链兜底使用自有 Pages downloads/，非 Release 直链原样返回", () => {
    const direct = UPDATE_CONFIG.getDownloadUrl("2.8.1", "android-tv");
    expect(direct).toBe("https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk");
    const acc = getAcceleratedBrowserDownloadUrl(
      "https://github.com/zqryv/ZTV/releases/download/v2.8.1/ZTV-v2.8.1-android-tv.apk",
    );
    expect(acc).toBe(direct);
    expect(getAcceleratedBrowserDownloadUrl("https://zqryv.github.io/ZTV/")).toBe(
      "https://zqryv.github.io/ZTV/",
    );
  });
});
