import { Platform } from "react-native";

/**
 * 鸿蒙原生桥的 Web 侧适配层（v2.8.1）。
 *
 * ## 背景
 *
 * v2.8.0 的鸿蒙包是纯 WebView 套壳，Web 代码默认「有浏览器全能力」。
 * 但鸿蒙 Web 组件缺少 MSE，因此 HLS 播不了；也没有 expo-file-system，
 * 离线缓存与更新包下载都失效。
 *
 * v2.8.1 起，`harmony/entry/.../pages/Index.ets` 会注入 `window.ztvNative`，
 * 由 ArkTS 侧用系统 Kit 提供下载 / 缓存 / 打开文件三项能力。
 * 本文件是 Web 侧的探测与包装层：
 *
 * - 探测不到 `window.ztvNative` → 所有函数返回「不可用」，
 *   调用方自动退回原有实现（Android / iOS / 桌面行为完全不变）；
 * - 探测到 → 走原生，失败时同样退回，保证不会因为桥异常而功能中断。
 *
 * 设计上刻意**不做能力缓存**：桥是在 `onPageBegin` 注入的，
 * 首屏最早的一次调用可能早于注入完成，每次现读 `window` 才能避免误判。
 */

/** ArkTS 侧暴露的桥接口（仅声明用到的部分） */
interface HarmonyNativeBridge {
  platform: string;
  version: string;
  download(
    url: string,
    name: string,
    onProgress?: (received: number, total: number) => void,
  ): Promise<string>;
  cacheRead(kind: string, key: string): Promise<string | null>;
  cacheWrite(kind: string, key: string, base64: string): Promise<void>;
  cacheClear(kind: string): Promise<boolean>;
  cacheSize(kind: string): Promise<string>;
  openFile(path: string, mime?: string): Promise<boolean>;
}

/** 安全读取全局桥对象；非 Web 环境或未注入时返回 null */
const readBridge = (): HarmonyNativeBridge | null => {
  if (typeof globalThis === "undefined") return null;
  const candidate = (globalThis as any).ztvNative as HarmonyNativeBridge | undefined;
  if (!candidate || typeof candidate.download !== "function") return null;
  return candidate;
};

/** ArrayBuffer → base64（Web 环境有 btoa 时优先用它，更快） */
const bufferToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  // 分块拼接，避免超大数组触发 apply 参数上限
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  if (typeof btoa === "function") return btoa(binary);
  // 极少数环境无 btoa：手写兜底
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? chars[b2 & 63] : "=";
  }
  return out;
};

/** base64 → Uint8Array */
const base64ToBuffer = (b64: string): Uint8Array => {
  if (typeof atob === "function") {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = chars.indexOf(clean[i]);
    const c1 = chars.indexOf(clean[i + 1]);
    const c2 = i + 2 < clean.length ? chars.indexOf(clean[i + 2]) : -1;
    const c3 = i + 3 < clean.length ? chars.indexOf(clean[i + 3]) : -1;
    if (c0 < 0 || c1 < 0) break;
    if (pos < out.length) out[pos++] = (c0 << 2) | (c1 >> 4);
    if (c2 >= 0 && pos < out.length) out[pos++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (c3 >= 0 && pos < out.length) out[pos++] = ((c2 & 3) << 6) | c3;
  }
  return out;
};

export const HarmonyBridge = {
  /** 是否运行在「带原生桥的鸿蒙 App」内 */
  isAvailable(): boolean {
    return readBridge() !== null;
  },

  /** 桥自报的平台与版本，便于设置页展示与排障 */
  describe(): string {
    const bridge = readBridge();
    if (!bridge) return "";
    return `HarmonyOS 原生桥 ${bridge.version ?? ""}`.trim();
  },

  /**
   * 用原生栈下载文件，返回沙箱内本地路径。
   * 桥不可用时抛错，调用方据此退回 Web 下载实现。
   */
  async download(
    url: string,
    fileName: string,
    onProgress?: (received: number, total: number) => void,
  ): Promise<string> {
    const bridge = readBridge();
    if (!bridge) throw new Error("HARMONY_BRIDGE_UNAVAILABLE");
    return bridge.download(url, fileName, onProgress);
  },

  /** 读取缓存字节；不存在返回 null（不是错误） */
  async cacheRead(kind: string, key: string): Promise<Uint8Array | null> {
    const bridge = readBridge();
    if (!bridge) return null;
    const b64 = await bridge.cacheRead(kind, key);
    return b64 ? base64ToBuffer(b64) : null;
  },

  /** 写入缓存字节 */
  async cacheWrite(kind: string, key: string, bytes: Uint8Array): Promise<boolean> {
    const bridge = readBridge();
    if (!bridge) return false;
    try {
      await bridge.cacheWrite(kind, key, bufferToBase64(bytes));
      return true;
    } catch {
      return false;
    }
  },

  /** 清空某分类缓存 */
  async cacheClear(kind: string): Promise<boolean> {
    const bridge = readBridge();
    if (!bridge) return false;
    try {
      return await bridge.cacheClear(kind);
    } catch {
      return false;
    }
  },

  /** 某分类缓存占用字节数 */
  async cacheSize(kind: string): Promise<number> {
    const bridge = readBridge();
    if (!bridge) return 0;
    try {
      const raw = await bridge.cacheSize(kind);
      const n = Number.parseInt(String(raw ?? "0"), 10);
      return Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  },

  /** 把已下载的本地文件交给系统打开 */
  async openFile(filePath: string, mime?: string): Promise<boolean> {
    const bridge = readBridge();
    if (!bridge) return false;
    try {
      return await bridge.openFile(filePath, mime);
    } catch {
      return false;
    }
  },
};

/**
 * 当前环境是否需要绕过 Web 限制走原生能力。
 *
 * 判据只有「桥是否可用」，不再叠加 Platform.OS 判断：
 * 桥只会在鸿蒙原生容器里被注入，因此这个判断本身就足够精确，
 * 同时避免 Platform 在鸿蒙 Web 容器里上报混乱导致漏判。
 */
export const hasHarmonyNativeBridge = (): boolean => HarmonyBridge.isAvailable();

/** 鸿蒙原生容器内的 Web 环境标识（供设置页展示） */
export const getHarmonyRuntimeLabel = (): string | null => {
  if (!HarmonyBridge.isAvailable()) return null;
  const os = String((Platform as any)?.OS ?? "");
  return os === "web" ? "HarmonyOS App（原生能力桥接）" : null;
};
