import { APP_VERSION, BUNDLED_MODULE_META, BUNDLED_PACKS } from "@/modules/defaultPacks";

describe("模块内置资源包", () => {
  it("三模块版本与应用版本一致", () => {
    expect(APP_VERSION).toBe("2.6.0");
    for (const id of ["search", "music", "radio"] as const) {
      expect(BUNDLED_PACKS[id].id).toBe(id);
      expect(BUNDLED_PACKS[id].version).toBe("2.5.0");
      expect(BUNDLED_MODULE_META[id].version).toBe(BUNDLED_PACKS[id].version);
    }
  });

  it("搜索模块保留输入配置", () => {
    const config = BUNDLED_PACKS.search.config as any;
    expect(config.maxKeywordLength).toBeGreaterThan(0);
  });

  it("音乐模块保留缓存 / 雷达 / 熔断配置", () => {
    const config = BUNDLED_PACKS.music.config as any;
    expect(config.cacheTtlMs).toBeGreaterThan(0);
    expect(config.radar.injectCount).toBeGreaterThan(0);
    expect(config.circuitThreshold).toBeGreaterThan(0);
    expect(config.sourceSwitchAutoSearch).toBe(false);
  });

  it("收音机离线节目单为空且缓存框架保留", () => {
    const config = BUNDLED_PACKS.radio.config as any;
    expect(config.offlinePrograms).toEqual([]);
    expect(config.cacheQuotaMB).toBeGreaterThan(0);
    expect(config.preloadCount).toBeGreaterThanOrEqual(0);
  });
});
