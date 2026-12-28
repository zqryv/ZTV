/**
 * 国内优先重建版更新服务回归防护（v2.8.1）。
 *
 * 钉住四件事：
 *  1) 检查更新优先请求自有 Pages 的 update.json，并解析出版本号、构建指纹与 Pages 直链；
 *  2) 同版本号下 buildId 不同即可识别新构建（2.8.1 内持续可更新）；
 *  3) 下载 URL 以 Pages downloads/ 置顶，且失败才换 gh-proxy / GitHub 直连；
 *  4) 本地安装包必须体积精确匹配才复用，避免装回旧包。
 */
import updateService, { splitDownloadRanges } from "@/services/updateService";
import { UPDATE_CONFIG, getAcceleratedBrowserDownloadUrl, normalizeAppVersion } from "@/constants/UpdateConfig";
import * as FileSystem from "expo-file-system";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("expo-intent-launcher", () => ({}));
jest.mock("expo-file-system", () => ({
  documentDirectory: "file:///doc/",
  getInfoAsync: jest.fn(async () => ({ exists: false, size: 0 })),
  deleteAsync: jest.fn(async () => undefined),
  createDownloadResumable: jest.fn(),
  moveAsync: jest.fn(async () => undefined),
}));
jest.mock("@/utils/DeviceUtils", () => ({
  DeviceUtils: { isHarmonyOSNext: () => false, isHarmonyOSAndroid: () => false, isTV: () => true },
}));
jest.mock("@/services/harmonyBridge", () => ({ HarmonyBridge: { isAvailable: () => false } }));
jest.mock("react-native-blob-util", () => ({
  fs: { appendFile: jest.fn(async () => undefined), hash: jest.fn(async () => "") },
}));

const MANIFEST = {
  schema: 1,
  version: "2.8.1",
  buildId: "abcdef1234567890",
  builtAt: "2026-12-28T10:00:00.000Z",
  assets: {
    "android-tv": {
      name: "ZTV-v2.8.1-android-tv.apk",
      url: "https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk",
      size: 71354283,
      sha256: "a".repeat(64),
    },
  },
};

describe("国内优先更新检查", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("优先读取自有 Pages update.json 并返回构建指纹与 Pages 直链", async () => {
    const fetchMock = jest.fn(async (url: string) => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify(MANIFEST),
    }));
    (globalThis as any).fetch = fetchMock;

    const info = await updateService.checkVersion(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("https://zqryv.github.io/ZTV/update.json");
    expect(info.version).toBe("2.8.1");
    expect(info.buildId).toBe("abcdef1234567890");
    expect(info.downloadUrl).toBe("https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk");
    expect(info.downloadUrls.some((u) => u.includes("gh-proxy.com"))).toBe(true);
  });

  it("版本号归一忽略自动发版序号后缀，国内浏览器直链指向 Pages", () => {
    expect(normalizeAppVersion("v2.8.1-9")).toBe("2.8.1");
    expect(
      getAcceleratedBrowserDownloadUrl("https://github.com/zqryv/ZTV/releases/download/v2.8.1/ZTV-v2.8.1-android-tv.apk"),
    ).toBe("https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk");
  });

  it("下载候选以 Pages downloads/ 置顶", () => {
    const urls = UPDATE_CONFIG.getDownloadUrls("ZTV-v2.8.1-android-tv.apk", "v2.8.1");
    expect(urls[0]).toBe("https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk");
    expect(urls.length).toBeGreaterThan(1);
  });
});

describe("版本判定与本地包复用", () => {
  it("同版本号下构建指纹不同即视为有更新", () => {
    expect(updateService.isUpdateAvailable("2.8.1", "abcdef1234567890")).toBe(true);
    expect(updateService.isUpdateAvailable("2.8.1", "")).toBe(false);
    expect(updateService.compareVersions("2.8.1", "2.8.1")).toBe(0);
  });

  it("本地文件名带构建指纹，跨构建不误复用旧包", () => {
    const name = updateService.getLocalAssetName("ZTV-v2.8.1-android-tv.apk", "abcdef1234567890");
    expect(name).toBe("ZTV-v2.8.1-android-tv-abcdef123456.apk");
  });

  it("findExistingAsset 要求体积精确匹配，旧包体积不符则删除", async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({
      exists: true,
      size: 70000000,
    });
    const size = await updateService.findExistingAsset(
      "file:///doc/ZTV-v2.8.1-android-tv-abcdef123456.apk",
      71354283,
    );
    expect(size).toBe(0);
    expect(FileSystem.deleteAsync).toHaveBeenCalled();
  });
});

describe("国内慢链路并行 Range 分片", () => {
  it("按固定大小切出完整且无重叠的闭区间", () => {
    const ranges = splitDownloadRanges(10, 4);
    expect(ranges).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
      { start: 8, end: 9 },
    ]);
    expect(splitDownloadRanges(0, 4)).toEqual([]);
  });

  it("对 Pages 已知体积安装包发起带 Range 头的并行分片并原生拼接", async () => {
    const bytes = 9 * 1024 * 1024;
    const chunkSize = 4 * 1024 * 1024;
    updateService.setExpectedAssetBytes(bytes);
    updateService.setExpectedAssetSha256("");
    (FileSystem.getInfoAsync as jest.Mock).mockImplementation(async (uri: string) => {
      const match = /\.chunk-(\d+)$/.exec(String(uri));
      if (!match) return { exists: false, size: 0 };
      const index = Number(match[1]);
      return { exists: true, size: Math.min(chunkSize, bytes - index * chunkSize) };
    });
    (FileSystem.createDownloadResumable as jest.Mock).mockImplementation(
      () => ({ downloadAsync: async () => ({ uri: "file:///doc/chunk", status: 206 }) }),
    );
    const partUri = "file:///doc/ZTV-v2.8.1-android-tv.apk.part";
    const done = await (updateService as any).downloadParallel(
      "https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android-tv.apk",
      partUri,
      bytes,
    );
    expect(done).toBe(true);
    const calls = (FileSystem.createDownloadResumable as jest.Mock).mock.calls;
    expect(calls.length).toBe(3);
    expect(calls[0][2].headers.Range).toBe(`bytes=0-${chunkSize - 1}`);
    expect(calls[1][2].headers.Range).toBe(`bytes=${chunkSize}-${chunkSize * 2 - 1}`);
    expect(FileSystem.moveAsync).toHaveBeenCalledWith({ from: `${partUri}.chunk-0`, to: partUri });
    const blobUtil = require("react-native-blob-util");
    expect(blobUtil.fs.appendFile).toHaveBeenCalledTimes(2);
    expect(blobUtil.fs.appendFile.mock.calls[0][2]).toBe("uri");
    updateService.setExpectedAssetBytes(0);
  });
});
