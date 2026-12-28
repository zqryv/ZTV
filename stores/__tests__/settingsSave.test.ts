/**
 * 设置保存与 API 全新设置预填回归防护（v2.8.1）。
 *
 * 钉住两件事：
 *  1) 全新设置默认预填 https://，保存时视为「未配置」而不是拼成 https://https:/；
 *  2) saveSettings 把 apiBaseUrl / remoteInputEnabled / m3uUrl 等真正写入持久化，
 *     且用户输入的 http:// 与裸 IP:端口地址不被强制改写。
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import { normalizeApiBaseUrl, useSettingsStore } from "../settingsStore";
import { SettingsManager, LiveSourcesManager } from "@/services/storage";
import { api } from "@/services/api";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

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

  it("设置页保存按钮始终可用，不因 hasChanges 门控而表现为保存功能缺失", () => {
    const code = readFileSync(resolve(process.cwd(), "app/settings.tsx"), "utf8");
    expect(code).toContain('testID="settings-save-button"');
    expect(code).not.toContain("disabled={!hasChanges");
    expect(code).toContain("useSettingsStore.subscribe");
  });
});

describe("设置保存生效", () => {
  it("saveSettings 持久化全部设置并同步到 api 服务", async () => {
    const saveSpy = jest.spyOn(SettingsManager, "save").mockResolvedValue(undefined);
    const getSpy = jest.spyOn(SettingsManager, "get").mockResolvedValue({
      apiBaseUrl: "https://",
      m3uUrl: "",
      remoteInputEnabled: false,
      videoSource: { enabledAll: true, sources: {} },
    });
    const urlSpy = jest.spyOn(api, "setBaseUrl").mockImplementation(() => undefined);
    jest.spyOn(LiveSourcesManager, "get").mockResolvedValue({
      version: 1,
      sources: [],
      bindings: { tv: null, mtv: null },
      disabledBuiltinIds: [],
    });

    const store = useSettingsStore.getState();
    store.setApiBaseUrl("http://192.168.1.8:3000");
    store.setRemoteInputEnabled(true);
    await store.saveSettings();

    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        apiBaseUrl: "http://192.168.1.8:3000",
        remoteInputEnabled: true,
      }),
    );
    expect(urlSpy).toHaveBeenCalledWith("http://192.168.1.8:3000");

    saveSpy.mockRestore();
    getSpy.mockRestore();
    urlSpy.mockRestore();
    useSettingsStore.setState({ apiBaseUrl: "https://", remoteInputEnabled: false });
  });
});
