/**
 * 更新通道路由回归测试（v2.8.1 国内网络稳定性）。
 *
 * 覆盖：
 *  - 下载镜像前缀包含 OrionTV 同款 ghfast.top，且直连仍在末位；
 *  - getDownloadCandidates 返回「多镜像 + 直连」完整候选；
 *  - 国内通道下 getReleaseAssetUrls 把全部非空镜像（含排首位的 ghproxy.net）都放进国内组，
 *    修复旧实现 slice(1) 丢掉首位镜像的问题；
 *  - 版本检查候选仍以 Pages version.json 置顶（无 CDN 缓存滞后）。
 */
import { UPDATE_CONFIG, DOWNLOAD_MIRROR_PREFIXES } from "@/constants/UpdateConfig";
import {
  DOWNLOAD_MIRROR_PREFIXES as CHANNEL_MIRROR_PREFIXES,
  getDomesticUpdateEnabled,
  getGithubOfficialAssetInfo,
  getReleaseAssetUrls,
  getVersionChannelUrls,
  resetDomesticUpdateCache,
  setDomesticUpdateEnabled,
  setUpdateRegion,
} from "@/services/updateChannels";

const mockStorage: Record<string, string> = {};

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async (key: string) => mockStorage[key] ?? null),
  setItem: jest.fn(async (key: string, value: string) => {
    mockStorage[key] = value;
    return undefined;
  }),
  removeItem: jest.fn(async (key: string) => {
    delete mockStorage[key];
    return undefined;
  }),
}));

const DIRECT =
  "https://github.com/zqryv/ZTV/releases/download/v2.8.1/ZTV-v2.8.1-android-tv.apk";

describe("下载镜像配置（国内加速）", () => {
  it("常量与通道两处镜像前缀一致，包含多家国内镜像且直连在末位", () => {
    expect(DOWNLOAD_MIRROR_PREFIXES).toEqual(CHANNEL_MIRROR_PREFIXES);
    expect(DOWNLOAD_MIRROR_PREFIXES).toContain("https://ghfast.top/");
    expect(DOWNLOAD_MIRROR_PREFIXES).toContain("https://ghproxy.net/");
    expect(DOWNLOAD_MIRROR_PREFIXES).toContain("https://gh-proxy.com/");
    // 新增国内镜像渠道，避免单一镜像限速拖慢更新
    expect(DOWNLOAD_MIRROR_PREFIXES).toContain("https://github.moeyy.xyz/");
    expect(DOWNLOAD_MIRROR_PREFIXES).toContain("https://ghproxy.cc/");
    expect(DOWNLOAD_MIRROR_PREFIXES.length).toBeGreaterThanOrEqual(8);
    expect(DOWNLOAD_MIRROR_PREFIXES[DOWNLOAD_MIRROR_PREFIXES.length - 1]).toBe("");
  });

  it("getDownloadCandidates 返回全部镜像 + 直连，供失败时自动换源", () => {
    const candidates = UPDATE_CONFIG.getDownloadCandidates("2.8.1", "android-tv");
    expect(candidates).toEqual(DOWNLOAD_MIRROR_PREFIXES.map((prefix) => `${prefix}${DIRECT}`));
    expect(candidates.some((url) => url.startsWith("https://ghfast.top/"))).toBe(true);
    expect(candidates[candidates.length - 1]).toBe(DIRECT);
  });

  it("非下载直链不套镜像，原样返回", () => {
    const page = "https://github.com/zqryv/ZTV/releases/tag/v2.8.1";
    expect(UPDATE_CONFIG.getDownloadCandidates("2.8.1", "harmony-app")).toEqual([page]);
  });
});

describe("getReleaseAssetUrls（按网络区域重排）", () => {
  beforeEach(() => {
    delete mockStorage.ztv_update_region;
    delete mockStorage.ztv_update_preferred_base;
  });

  it("国内通道：首选 edgeone.gh-proxy.com，包含 gh-proxy.com / ghproxy.net / ghfast.top，直连作为兜底保留", async () => {
    await setUpdateRegion("domestic");
    const urls = await getReleaseAssetUrls(DIRECT);
    expect(urls[0]).toBe(`https://edgeone.gh-proxy.com/${DIRECT}`);
    expect(urls).toContain(`https://gh-proxy.com/${DIRECT}`);
    expect(urls).toContain(`https://ghfast.top/${DIRECT}`);
    expect(urls).toContain(`https://ghproxy.net/${DIRECT}`);
    expect(urls).toContain(DIRECT);
    // 不应重复
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("海外通道：直连排首位，镜像仍保留兜底", async () => {
    await setUpdateRegion("overseas");
    const urls = await getReleaseAssetUrls(DIRECT);
    expect(urls[0]).toBe(DIRECT);
    expect(urls).toContain(`https://ghproxy.net/${DIRECT}`);
    expect(urls).toContain(`https://ghfast.top/${DIRECT}`);
  });

  it("非 Release 直链不做镜像改写", async () => {
    const page = "https://github.com/zqryv/ZTV/releases/tag/v2.8.1";
    expect(await getReleaseAssetUrls(page)).toEqual([page]);
  });
});

describe("getVersionChannelUrls", () => {
  it("Pages 的 version.json 始终置顶", async () => {
    await setUpdateRegion("domestic");
    const urls = await getVersionChannelUrls();
    expect(urls[0]).toMatch(/^https:\/\/zqryv\.github\.io\/ZTV\/version\.json\?t=\d+$/);
    expect(urls.some((url) => url.includes("fastly.jsdelivr.net"))).toBe(true);
  });
});

describe("增量更新清单候选（v2.8.1）", () => {
  it("清单名由安装包名推导，位置在 Pages 的 deltas/ 目录", () => {
    expect(UPDATE_CONFIG.getDeltaManifestName("ZTV-v2.8.1-android.apk")).toBe(
      "ZTV-v2.8.1-android.delta.json",
    );
    expect(UPDATE_CONFIG.getDeltaManifestName("ZTV-v2.8.1-android-tv.apk")).toBe(
      "ZTV-v2.8.1-android-tv.delta.json",
    );
  });

  it("Pages deltas 置顶（国内可达、无 403/404），其后是镜像与直连兜底", () => {
    const urls = UPDATE_CONFIG.getDeltaManifestUrls("2.8.1", "ZTV-v2.8.1-android.apk");
    expect(urls[0]).toMatch(
      /^https:\/\/zqryv\.github\.io\/ZTV\/deltas\/ZTV-v2\.8\.1-android\.delta\.json\?t=\d+$/,
    );
    expect(urls).toContain(
      "https://gh-proxy.com/https://github.com/zqryv/ZTV/releases/download/v2.8.1/ZTV-v2.8.1-android.delta.json",
    );
    expect(urls[urls.length - 1]).toMatch(
      /^https:\/\/github\.com\/zqryv\/ZTV\/releases\/download\/v2\.8\.1\/ZTV-v2\.8\.1-android\.delta\.json\?t=\d+$/,
    );
    // 去除时间戳后不应有重复候选
    expect(new Set(urls.map((url) => url.split("?")[0])).size).toBe(urls.length);
  });

  it("非 APK 资产不生成清单地址", () => {
    expect(UPDATE_CONFIG.getDeltaManifestUrls("2.8.1", "ZTV-v2.8.1-harmony-web.zip")).toEqual([]);
    expect(UPDATE_CONFIG.getDeltaManifestUrls("2.8.1", "")).toEqual([]);
  });
});

describe("统一更新清单与 Pages 托管安装包（v2.8.1 更新引擎 v3）", () => {
  it("清单候选：Pages 置顶，其次 Release 直链与国内镜像，去重且带时间戳", () => {
    const urls = UPDATE_CONFIG.getUpdateManifestUrls();
    expect(urls[0]).toMatch(
      /^https:\/\/zqryv\.github\.io\/ZTV\/update-manifest\.json\?t=\d+$/,
    );
    expect(urls[1]).toMatch(
      /^https:\/\/github\.com\/zqryv\/ZTV\/releases\/latest\/download\/update-manifest\.json\?t=\d+$/,
    );
    expect(urls.some((url) => url.startsWith("https://ghproxy.net/"))).toBe(true);
    expect(urls.some((url) => url.startsWith("https://ghfast.top/"))).toBe(true);
    expect(new Set(urls.map((url) => url.split("?")[0])).size).toBe(urls.length);
  });

  it("Pages 托管安装包地址带 buildId 版本参数，绕开 CDN 旧缓存", () => {
    expect(UPDATE_CONFIG.getPagesAssetUrl("ZTV-v2.8.1-android.apk", "1ee80463e638f49c")).toBe(
      "https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android.apk?v=1ee80463e638f49c",
    );
    // 文件名编码，空文件名返回空串
    expect(UPDATE_CONFIG.getPagesAssetUrl("ZTV v2.8.1+android.apk", "abc")).toBe(
      "https://zqryv.github.io/ZTV/downloads/ZTV%20v2.8.1%2Bandroid.apk?v=abc",
    );
    expect(UPDATE_CONFIG.getPagesAssetUrl("", "abc")).toBe("");
    expect(UPDATE_CONFIG.getPagesAssetUrl("ZTV-v2.8.1-android.apk", "")).toBe(
      "https://zqryv.github.io/ZTV/downloads/ZTV-v2.8.1-android.apk",
    );
  });
});

describe("getGithubOfficialAssetInfo（GitHub 官方 Asset API 下载通道）", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("按官方 asset.url 生成 API 下载地址并附带 sha256 digest，重复调用命中缓存", async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        tag_name: "v2.8.1",
        draft: false,
        prerelease: false,
        assets: [
          {
            id: 927599704,
            name: "ZTV-v2.8.1-android-tv.apk",
            state: "uploaded",
            browser_download_url: DIRECT,
            url: "https://api.github.com/repos/zqryv/ZTV/releases/assets/927599704",
            digest: "sha256:404a0fd9d522ae8674975f524e1f71cac736b66e59809e1b1f8ee1907e2652d6",
            size: 71279196,
          },
        ],
      }),
    }));
    global.fetch = mockFetch as unknown as typeof fetch;

    const first = await getGithubOfficialAssetInfo(DIRECT);
    const second = await getGithubOfficialAssetInfo(DIRECT);
    expect(first).not.toBeNull();
    expect(first?.apiUrl).toBe("https://api.github.com/repos/zqryv/ZTV/releases/assets/927599704");
    expect(first?.sha256).toBe("404a0fd9d522ae8674975f524e1f71cac736b66e59809e1b1f8ee1907e2652d6");
    expect(second?.apiUrl).toBe(first?.apiUrl);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("非 Release 下载直链不查询 API；资产地址与标签不符时拒绝使用", async () => {
    const mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
    expect(await getGithubOfficialAssetInfo("https://example.com/a.apk")).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();

    const evilDirect = "https://github.com/zqryv/ZTV/releases/download/v2.8.1/evil-check.apk";
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        tag_name: "v2.8.1",
        draft: false,
        prerelease: false,
        assets: [
          {
            id: 123,
            name: "evil-check.apk",
            state: "uploaded",
            browser_download_url: "https://evil.example/evil-check.apk",
            url: "https://api.github.com/repos/zqryv/ZTV/releases/assets/123",
            digest: "sha256:" + "a".repeat(64),
            size: 100,
          },
        ],
      }),
    })) as unknown as typeof fetch;
    expect(await getGithubOfficialAssetInfo(evilDirect)).toBeNull();
  });
});

describe("「国内更新」开关（v2.8.1 第十七轮，参考 v2rayN）", () => {
  afterEach(async () => {
    await setDomesticUpdateEnabled(false);
    await setUpdateRegion("auto");
  });

  it("默认关闭；开启后持久化，清掉内存缓存仍能读回", async () => {
    resetDomesticUpdateCache();
    expect(await getDomesticUpdateEnabled()).toBe(false);
    await setDomesticUpdateEnabled(true);
    resetDomesticUpdateCache();
    expect(await getDomesticUpdateEnabled()).toBe(true);
  });

  it("开启后安装包候选只保留国内镜像，不再包含 GitHub 直连", async () => {
    await setUpdateRegion("auto");
    await setDomesticUpdateEnabled(true);
    const urls = await getReleaseAssetUrls(DIRECT);
    expect(urls.length).toBeGreaterThanOrEqual(9);
    expect(urls).not.toContain(DIRECT);
    for (const url of urls) {
      expect(url.endsWith(DIRECT)).toBe(true);
      expect(url).not.toBe(DIRECT);
    }

    const manifestUrls = UPDATE_CONFIG.getUpdateManifestUrls(true);
    expect(manifestUrls[0]).toContain("/update-manifest.json");
    expect(manifestUrls.some((url) => url.startsWith("https://github.com/"))).toBe(false);

    const deltaUrls = UPDATE_CONFIG.getDeltaManifestUrls("2.8.1", "ZTV-v2.8.1-android-tv.apk", true);
    expect(deltaUrls[0]).toContain("/deltas/");
    expect(deltaUrls.some((url) => url.startsWith("https://github.com/"))).toBe(false);
  });

  it("关闭后恢复直连兜底", async () => {
    await setDomesticUpdateEnabled(false);
    await setUpdateRegion("auto");
    const urls = await getReleaseAssetUrls(DIRECT);
    expect(urls).toContain(DIRECT);
  });
});
