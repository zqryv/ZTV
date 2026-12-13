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
  LOCAL_BUILD_INFO: { buildId: "local1111", version: "0.0.0-test", builtAt: "" },
  getLocalBuildId: () => "local1111",
}));

import updateService from "@/services/updateService";

/**
 * 版本号断言不能写死具体数字：每次发版都会改 package.json，
 * 写死会让回归测试在「版本号刚好等于写死值」时集体误报。
 * 这里改为基于当前版本动态推导「更高 / 更低 / 相同」三个坐标。
 */
const current = updateService.getCurrentVersion();

/** 把版本号的最后一段 +1，得到严格更高的版本 */
function bumpPatch(v: string): string {
  const parts = v.split(".").map((p) => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[parts.length - 1] += 1;
  return parts.join(".");
}

/** 把版本号的中间段 +1、末段归零，得到一个更大跨度的版本 */
function bumpMinor(v: string): string {
  const parts = v.split(".").map((p) => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[1] += 1;
  parts[2] = 0;
  return parts.join(".");
}

/** 把版本号的末段 -1（末段为 0 时退到更低的构造），得到更低的版本 */
function lowerVersion(v: string): string {
  const parts = v.split(".").map((p) => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  if (parts[2] > 0) parts[2] -= 1;
  else parts[0] = Math.max(0, parts[0] - 1);
  return parts.join(".");
}

describe("isUpdateAvailable（版本号 + 构建指纹双重判定）", () => {
  it("远端版本更高 → 有更新", () => {
    expect(updateService.isUpdateAvailable(bumpPatch(current), "")).toBe(true);
    expect(updateService.isUpdateAvailable(bumpMinor(current), "anything")).toBe(true);
  });

  it("远端版本更低 → 无更新", () => {
    expect(updateService.isUpdateAvailable(lowerVersion(current), "remote999")).toBe(false);
  });

  it("版本号相同 + 构建指纹不同 → 有更新（本次核心修复）", () => {
    expect(updateService.isUpdateAvailable(current, "remote999")).toBe(true);
  });

  it("版本号相同 + 构建指纹相同 → 无更新", () => {
    expect(updateService.isUpdateAvailable(current, "local1111")).toBe(false);
  });

  it("版本号相同 + 远端无指纹 → 无更新（不误报）", () => {
    expect(updateService.isUpdateAvailable(current, "")).toBe(false);
    expect(updateService.isUpdateAvailable(current, "   ")).toBe(false);
  });

  it("空远端版本 → 无更新", () => {
    expect(updateService.isUpdateAvailable("", "remote999")).toBe(false);
  });

  it("本机有指纹、远端版本更高时优先按版本判定", () => {
    // 即使指纹相同，版本号更高也必须提示更新
    expect(updateService.isUpdateAvailable(bumpPatch(current), "local1111")).toBe(true);
  });

  it("远端版本更低时即使指纹不同也不提示降级", () => {
    expect(updateService.isUpdateAvailable(lowerVersion(current), "remote999")).toBe(false);
  });
});

describe("getLocalAssetName（同版本覆盖发布时避免复用旧包）", () => {
  it("带指纹时把指纹编进文件名，扩展名保留", () => {
    const name = updateService.getLocalAssetName(
      "ZTV-v2.8.1-android-tv.apk",
      "56c5c8447c724578",
    );
    expect(name).toBe("ZTV-v2.8.1-android-tv-56c5c8447c72.apk");
  });

  it("不同构建落到不同文件名", () => {
    const a = updateService.getLocalAssetName("ZTV-v2.8.1-android.apk", "aaaa1111bbbb2222");
    const b = updateService.getLocalAssetName("ZTV-v2.8.1-android.apk", "cccc3333dddd4444");
    expect(a).not.toBe(b);
  });

  it("无指纹时退回原资产名，兼容旧调用方", () => {
    expect(updateService.getLocalAssetName("ZTV-v2.8.1-android.apk", "")).toBe(
      "ZTV-v2.8.1-android.apk",
    );
    expect(updateService.getLocalAssetName("ZTV-v2.8.1-android.apk")).toBe(
      "ZTV-v2.8.1-android.apk",
    );
  });

  it("文件名中的非法字符被替换，避免落到系统路径外", () => {
    const name = updateService.getLocalAssetName("../evil name.apk", "abc123");
    expect(name).not.toContain("/");
    expect(name).not.toContain(" ");
  });
});
