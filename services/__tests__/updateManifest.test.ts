/**
 * 统一更新清单解析测试（v2.8.1 更新引擎 v3）。
 */
import {
  UPDATE_MANIFEST_SCHEMA,
  manifestKeyForTarget,
  parseUpdateManifest,
  pickManifestAsset,
} from "@/services/updateManifest";

const SHA = "a".repeat(64);

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    schema: UPDATE_MANIFEST_SCHEMA,
    version: "2.8.1",
    buildId: "1ee80463e638f49c",
    builtAt: "2026-12-20T00:00:00Z",
    assets: {
      android: {
        name: "ZTV-v2.8.1-android.apk",
        size: 12345678,
        sha256: SHA,
        delta: { name: "ZTV-v2.8.1-android.delta.json", size: 2048, sha256: SHA },
      },
      "android-tv": {
        name: "ZTV-v2.8.1-android-tv.apk",
        size: 12345679,
        sha256: SHA.toUpperCase(),
      },
      "harmony-web": {
        name: "ZTV-v2.8.1-harmony-web.zip",
        size: 4096,
        sha256: SHA,
      },
    },
    ...overrides,
  };
}

describe("parseUpdateManifest", () => {
  it("解析合法清单：版本、构建指纹、各平台资产与增量引用", () => {
    const parsed = parseUpdateManifest(validManifest());
    expect(parsed).not.toBeNull();
    expect(parsed!.version).toBe("2.8.1");
    expect(parsed!.buildId).toBe("1ee80463e638f49c");
    expect(parsed!.assets.android.name).toBe("ZTV-v2.8.1-android.apk");
    expect(parsed!.assets.android.sha256).toBe(SHA);
    expect(parsed!.assets.android.delta).toEqual({
      name: "ZTV-v2.8.1-android.delta.json",
      size: 2048,
      sha256: SHA,
    });
    // 大写哈希统一转小写
    expect(parsed!.assets["android-tv"].sha256).toBe(SHA);
    expect(parsed!.assets["android-tv"].delta).toBeUndefined();
  });

  it("拒绝 schema 不匹配、版本号非法、缺少 buildId 或资产为空的清单", () => {
    expect(parseUpdateManifest(null)).toBeNull();
    expect(parseUpdateManifest("not json")).toBeNull();
    expect(parseUpdateManifest(validManifest({ schema: 1 }))).toBeNull();
    expect(parseUpdateManifest(validManifest({ version: "v2.8.1" }))).toBeNull();
    expect(parseUpdateManifest(validManifest({ version: "2.8" }))).toBeNull();
    expect(parseUpdateManifest(validManifest({ buildId: "  " }))).toBeNull();
    expect(parseUpdateManifest(validManifest({ assets: {} }))).toBeNull();
    expect(parseUpdateManifest(validManifest({ assets: [] }))).toBeNull();
  });

  it("拒绝哈希格式错误、体积越界、增量引用不完整的资产", () => {
    const badHash = validManifest({
      assets: { android: { name: "a.apk", size: 100, sha256: "xyz" } },
    });
    expect(parseUpdateManifest(badHash)).toBeNull();

    const zeroSize = validManifest({
      assets: { android: { name: "a.apk", size: 0, sha256: SHA } },
    });
    expect(parseUpdateManifest(zeroSize)).toBeNull();

    const hugeSize = validManifest({
      assets: { android: { name: "a.apk", size: 3 * 1024 * 1024 * 1024, sha256: SHA } },
    });
    expect(parseUpdateManifest(hugeSize)).toBeNull();

    const badDelta = validManifest({
      assets: {
        android: {
          name: "a.apk",
          size: 100,
          sha256: SHA,
          delta: { name: "a.delta.json", size: 10, sha256: "bad" },
        },
      },
    });
    expect(parseUpdateManifest(badDelta)).toBeNull();
  });
});

describe("manifestKeyForTarget / pickManifestAsset", () => {
  it("设备目标映射到清单资产键", () => {
    expect(manifestKeyForTarget("android-tv")).toBe("android-tv");
    expect(manifestKeyForTarget("android")).toBe("android");
    expect(manifestKeyForTarget("harmony-android")).toBe("android");
    expect(manifestKeyForTarget("harmony-next")).toBe("harmony-web");
    expect(manifestKeyForTarget("ios")).toBe("ios");
    expect(manifestKeyForTarget("windows")).toBe("windows");
    expect(manifestKeyForTarget("macos")).toBe("macos");
    expect(manifestKeyForTarget("linux")).toBe("linux");
    expect(manifestKeyForTarget("harmony-app")).toBeNull();
    expect(manifestKeyForTarget("unknown")).toBeNull();
  });

  it("按目标取出安装包；清单里没有该平台时返回 null", () => {
    const manifest = parseUpdateManifest(validManifest())!;
    expect(pickManifestAsset(manifest, "android")?.name).toBe("ZTV-v2.8.1-android.apk");
    expect(pickManifestAsset(manifest, "harmony-android")?.name).toBe("ZTV-v2.8.1-android.apk");
    expect(pickManifestAsset(manifest, "android-tv")?.name).toBe("ZTV-v2.8.1-android-tv.apk");
    expect(pickManifestAsset(manifest, "harmony-next")?.name).toBe(
      "ZTV-v2.8.1-harmony-web.zip",
    );
    expect(pickManifestAsset(manifest, "ios")).toBeNull();
    expect(pickManifestAsset(manifest, "harmony-app")).toBeNull();
  });
});
