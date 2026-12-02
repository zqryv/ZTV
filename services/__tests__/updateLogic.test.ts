/**
 * 更新判定逻辑回归测试。
 *
 * 核心诉求：**版本号保持不变时，只要原代码或数据改动过，App 仍要能识别出更新**。
 * 判定依赖「远端构建指纹 vs 本机构建指纹」，因此这里把本机指纹 mock 成固定值，
 * 逐场景验证边界，重点覆盖旧包（无指纹）不误报更新。
 */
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

jest.mock("@/constants/BuildInfo", () => ({
  LOCAL_BUILD_INFO: { buildId: "local1111", version: "2.6.0", builtAt: "" },
  getLocalBuildId: () => "local1111",
}));

import updateService from "@/services/updateService";

describe("isUpdateAvailable（版本号 + 构建指纹双重判定）", () => {
  it("远端版本更高 → 有更新", () => {
    expect(updateService.isUpdateAvailable("2.7.0", "")).toBe(true);
    expect(updateService.isUpdateAvailable("3.0.0", "anything")).toBe(true);
  });

  it("远端版本更低 → 无更新", () => {
    expect(updateService.isUpdateAvailable("2.5.9", "remote999")).toBe(false);
  });

  it("版本号相同 + 构建指纹不同 → 有更新（本次核心修复）", () => {
    expect(updateService.isUpdateAvailable("2.6.0", "remote999")).toBe(true);
  });

  it("版本号相同 + 构建指纹相同 → 无更新", () => {
    expect(updateService.isUpdateAvailable("2.6.0", "local1111")).toBe(false);
  });

  it("版本号相同 + 远端无指纹 → 无更新（不误报）", () => {
    expect(updateService.isUpdateAvailable("2.6.0", "")).toBe(false);
    expect(updateService.isUpdateAvailable("2.6.0", "   ")).toBe(false);
  });

  it("空远端版本 → 无更新", () => {
    expect(updateService.isUpdateAvailable("", "remote999")).toBe(false);
  });

  it("本机有指纹、远端版本更高时优先按版本判定", () => {
    // 即使指纹相同，版本号更高也必须提示更新
    expect(updateService.isUpdateAvailable("2.6.1", "local1111")).toBe(true);
  });
});
