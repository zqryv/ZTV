import { HarmonyBridge, hasHarmonyNativeBridge, getHarmonyRuntimeLabel } from "@/services/harmonyBridge";

jest.mock("react-native", () => ({
  Platform: { OS: "web" },
}));

/** 造一个符合接口约定的假桥，模拟 ArkTS 侧注入的 window.ztvNative */
const installFakeBridge = () => {
  const state: Record<string, Uint8Array> = {};
  (globalThis as any).ztvNative = {
    platform: "harmony",
    version: "2.8.1",
    download: jest.fn(async (url: string, _name: string, onProgress?: any) => {
      onProgress?.(50, 100);
      onProgress?.(100, 100);
      return `/data/app/files/downloads/${_name}`;
    }),
    cacheRead: jest.fn(async (kind: string, key: string) => {
      const bytes = state[`${kind}/${key}`];
      return bytes ? Buffer.from(bytes).toString("base64") : null;
    }),
    cacheWrite: jest.fn(async (kind: string, key: string, b64: string) => {
      state[`${kind}/${key}`] = new Uint8Array(Buffer.from(b64, "base64"));
      return undefined;
    }),
    cacheClear: jest.fn(async () => true),
    cacheSize: jest.fn(async () => "2048"),
    openFile: jest.fn(async () => true),
  };
  return state;
};

afterEach(() => {
  delete (globalThis as any).ztvNative;
  jest.clearAllMocks();
});

describe("鸿蒙原生桥（Web 侧适配）", () => {
  it("未注入桥时判定为不可用，且所有能力安全降级", async () => {
    expect(hasHarmonyNativeBridge()).toBe(false);
    expect(HarmonyBridge.isAvailable()).toBe(false);
    expect(HarmonyBridge.describe()).toBe("");
    expect(await HarmonyBridge.cacheRead("audio", "x")).toBeNull();
    expect(await HarmonyBridge.cacheWrite("audio", "x", new Uint8Array([1]))).toBe(false);
    expect(await HarmonyBridge.cacheClear("audio")).toBe(false);
    expect(await HarmonyBridge.cacheSize("audio")).toBe(0);
    expect(await HarmonyBridge.openFile("/tmp/a.apk")).toBe(false);
    // 下载必须显式抛错，让调用方知道自己要退回 Web 实现
    await expect(HarmonyBridge.download("https://x/a", "a")).rejects.toThrow("HARMONY_BRIDGE_UNAVAILABLE");
  });

  it("注入桥后可识别，并能上报版本", () => {
    installFakeBridge();
    expect(hasHarmonyNativeBridge()).toBe(true);
    expect(HarmonyBridge.describe()).toContain("2.8.1");
    // 鸿蒙容器内 Platform.OS 为 web，应给出明确的运行时标签
    expect(getHarmonyRuntimeLabel()).toBe("HarmonyOS App（原生能力桥接）");
  });

  it("下载会透传进度，且返回本地路径", async () => {
    installFakeBridge();
    const events: number[] = [];
    const path = await HarmonyBridge.download("https://x/a", "pkg.apk", (_r, total) => {
      events.push(total);
    });
    expect(path).toContain("pkg.apk");
    expect(events.length).toBeGreaterThan(0);
  });

  it("缓存写入后能读回相同字节（base64 往返无损）", async () => {
    installFakeBridge();
    const original = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(await HarmonyBridge.cacheWrite("audio", "h1", original)).toBe(true);
    const back = await HarmonyBridge.cacheRead("audio", "h1");
    expect(back).not.toBeNull();
    expect(Array.from(back as Uint8Array)).toEqual(Array.from(original));
  });

  it("未命中缓存返回 null 而不是抛错（缓存 miss 是正常路径）", async () => {
    installFakeBridge();
    expect(await HarmonyBridge.cacheRead("audio", "never-written")).toBeNull();
  });

  it("缓存体积返回数值而非字符串", async () => {
    installFakeBridge();
    expect(await HarmonyBridge.cacheSize("audio")).toBe(2048);
  });

  it("桥内部抛错时不向调用方冒泡，统一降级为 false", async () => {
    (globalThis as any).ztvNative = {
      platform: "harmony",
      version: "2.8.1",
      download: jest.fn(),
      cacheRead: jest.fn(),
      cacheWrite: jest.fn(async () => {
        throw new Error("quota exceeded");
      }),
      cacheClear: jest.fn(async () => {
        throw new Error("io error");
      }),
      cacheSize: jest.fn(async () => {
        throw new Error("io error");
      }),
      openFile: jest.fn(async () => {
        throw new Error("no handler");
      }),
    };
    expect(await HarmonyBridge.cacheWrite("audio", "k", new Uint8Array([1]))).toBe(false);
    expect(await HarmonyBridge.cacheClear("audio")).toBe(false);
    expect(await HarmonyBridge.cacheSize("audio")).toBe(0);
    expect(await HarmonyBridge.openFile("/tmp/x")).toBe(false);
  });

  it("对象存在但缺少 download 方法时视为未注入（防御半初始化）", () => {
    (globalThis as any).ztvNative = { platform: "harmony" };
    expect(HarmonyBridge.isAvailable()).toBe(false);
  });
});
