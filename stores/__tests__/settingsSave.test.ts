/**
 * 设置保存与 API 全新设置预填回归防护（v2.8.1）。
 *
 * 钉住四件事：
 *  1) 全新设置默认预填 https://，保存时视为「未配置」而不是拼成 https://https:/；
 *  2) 设置页保存按钮始终可用，不因 hasChanges 门控而表现为「保存功能缺失」；
 *  3) saveSettings 统一落盘基础设置、直播源与绑定、视频缓存、自动检查，并回读校验；
 *  4) 设置页底部保存会先提交视频源表单草稿，不静默丢失用户输入。
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { normalizeApiBaseUrl, useSettingsStore } from "../settingsStore";
import { SettingsManager, LiveSourcesManager } from "@/services/storage";
import { api } from "@/services/api";
import { useVideoCacheStore } from "@/stores/videoCacheStore";
import { AUTO_CHECK_STORAGE_KEY, useUpdateStore } from "@/stores/updateStore";
import { __resetVideoCacheConfigCache } from "@/services/videoCache";

jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItem: jest.fn(async (key: string) => store.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    clear: jest.fn(async () => store.clear()),
  };
});

describe("API 地址归一化（全新设置预填 https://）", () => {
  it("仅剩协议前缀视为全新未配置，保存为空串", () => {
    expect(normalizeApiBaseUrl("https://")).toBe("");
    expect(normalizeApiBaseUrl("http://")).toBe("");
    expect(normalizeApiBaseUrl("")).toBe("");
  });

  it("保留用户显式输入的 http:// 与 https:// 地址，裁剪路径尾斜杠", () => {
    expect(normalizeApiBaseUrl("http://192.168.1.5:3000/")).toBe("http://192.168.1.5:3000");
    expect(normalizeApiBaseUrl("https://example.com/api/")).toBe("https://example.com/api");
  });

  it("裸 IP / 端口 / 域名按原规则补齐协议", () => {
    expect(normalizeApiBaseUrl("192.168.1.5:3000")).toBe("http://192.168.1.5:3000");
    expect(normalizeApiBaseUrl("example.com")).toBe("https://example.com");
  });

  it("全新安装时默认预填 https://", () => {
    expect(useSettingsStore.getState().apiBaseUrl).toBe("https://");
  });

  it("设置页保存按钮始终可用，且底部保存先提交视频源草稿", () => {
    const code = readFileSync(resolve(process.cwd(), "app/settings.tsx"), "utf8");
    expect(code).toContain('testID="settings-save-button"');
    expect(code).not.toContain("disabled={!hasChanges");
    expect(code).toContain("useSettingsStore.subscribe");
    expect(code).toContain("state.liveSources !== prev.liveSources");
    expect(code).toContain("state.liveBindings !== prev.liveBindings");
    expect(code).toContain("commitDraft()");
  });
});

describe("统一保存编排（覆盖全部可配置项）", () => {
  beforeEach(async () => {
    await (AsyncStorage as any).clear();
    __resetVideoCacheConfigCache();
  });

  it("saveSettings 持久化全部设置、直播源与绑定、缓存与自动检查，并同步到 api 服务", async () => {
    const urlSpy = jest.spyOn(api, "setBaseUrl").mockImplementation(() => undefined);
    const configSpy = jest
      .spyOn(useSettingsStore.getState(), "fetchServerConfig")
      .mockResolvedValue(undefined);

    const store = useSettingsStore.getState();
    store.setApiBaseUrl("http://192.168.1.8:3000");
    store.setRemoteInputEnabled(true);
    store.setM3uUrl("https://example.com/live.m3u8");
    const live = await store.addLiveSource("我的源", "https://example.com/live.m3u");
    await store.bindLiveSource("tv", live.sources[0].id);
    useVideoCacheStore.setState({
      enabled: false,
      preloadNext: false,
      quotaMB: 1024,
      hydrated: true,
    });
    useUpdateStore.setState({ autoCheckEnabled: false, initialized: true });

    await useSettingsStore.getState().saveSettings();

    const persisted = await SettingsManager.get();
    expect(persisted.apiBaseUrl).toBe("http://192.168.1.8:3000");
    expect(persisted.remoteInputEnabled).toBe(true);
    expect(persisted.m3uUrl).toBe("https://example.com/live.m3u8");

    const persistedLive = await LiveSourcesManager.get();
    expect(persistedLive.sources.some((s) => s.name === "我的源")).toBe(true);
    expect(persistedLive.bindings.tv).toBe(live.sources[0].id);

    expect(await AsyncStorage.getItem(AUTO_CHECK_STORAGE_KEY)).toBe("0");
    const cacheRaw = await AsyncStorage.getItem("ztv_video_cache_config_v1");
    expect(cacheRaw).toBeTruthy();
    expect(JSON.parse(cacheRaw!)).toEqual(
      expect.objectContaining({ enabled: false, preloadNext: false, quotaMB: 1024 }),
    );

    expect(urlSpy).toHaveBeenCalledWith("http://192.168.1.8:3000");
    expect(configSpy).toHaveBeenCalled();

    configSpy.mockRestore();
    urlSpy.mockRestore();
    useSettingsStore.setState({
      apiBaseUrl: "https://",
      remoteInputEnabled: false,
      m3uUrl: "",
      liveSources: [],
      liveBindings: { tv: null, mtv: null },
    });
    useVideoCacheStore.setState({ enabled: true, preloadNext: true, quotaMB: 512, hydrated: false });
    useUpdateStore.setState({ autoCheckEnabled: true, initialized: false });
  });

  it("缓存与更新开关尚未水合时不拿默认值覆盖已持久配置", async () => {
    await AsyncStorage.setItem(
      "ztv_video_cache_config_v1",
      JSON.stringify({ enabled: false, preloadNext: false, quotaMB: 256 }),
    );
    await AsyncStorage.setItem(AUTO_CHECK_STORAGE_KEY, "0");
    __resetVideoCacheConfigCache();
    useVideoCacheStore.setState({ enabled: true, preloadNext: true, quotaMB: 512, hydrated: false });
    useUpdateStore.setState({ autoCheckEnabled: true, initialized: false });

    await useSettingsStore.getState().saveSettings();

    expect(
      JSON.parse((await AsyncStorage.getItem("ztv_video_cache_config_v1"))!),
    ).toEqual(expect.objectContaining({ enabled: false, quotaMB: 256 }));
    expect(await AsyncStorage.getItem(AUTO_CHECK_STORAGE_KEY)).toBe("0");
  });

  it("写入校验失败时明确报错，不给出虚假的保存成功", async () => {
    jest.spyOn(SettingsManager, "save").mockResolvedValue(undefined);
    const getSpy = jest
      .spyOn(SettingsManager, "get")
      .mockResolvedValueOnce({
        apiBaseUrl: "https://",
        m3uUrl: "",
        remoteInputEnabled: false,
        videoSource: { enabledAll: true, sources: {} },
      })
      .mockResolvedValueOnce({
        apiBaseUrl: "https://not-saved.example",
        m3uUrl: "",
        remoteInputEnabled: false,
        videoSource: { enabledAll: true, sources: {} },
      });
    const urlSpy = jest.spyOn(api, "setBaseUrl").mockImplementation(() => undefined);

    await expect(useSettingsStore.getState().saveSettings()).rejects.toThrow("设置写入校验失败");
    expect(urlSpy).not.toHaveBeenCalled();

    getSpy.mockRestore();
    urlSpy.mockRestore();
  });
});
