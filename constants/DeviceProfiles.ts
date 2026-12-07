import { Dimensions, Platform } from "react-native";

/**
 * 联想智能电视 ideatv40E31Y 设备档案（v2.8.1）。
 *
 * 现场采集到的软硬件信息：
 *   产品型号   ideatv40E31Y
 *   硬件版本   H-E31Y-1
 *   软件版本   S0054.97.0353
 *   系统版本   4.0.4（Android 4.0.4 Ice Cream Sandwich，对应 API 15）
 *   序列号     HKF00103
 *   SoC        ARM Cortex-A9 双核 1GHz + Mali-400 MP2
 *   内存/存储  1GB DDR3 / 4GB eMMC
 *   屏幕       FHD 1920×1080，D-LED 直下式背光
 *   无线 MAC   54:27:1e:2e:98:4f
 *   有线 MAC   00:12:fe:01:a9:7e
 *
 * ## 关于这台设备的一个重要事实
 *
 * Android 4.0.4 是 API 15。本项目基于 React Native 0.74 / react-native-tvos 0.74，
 * 其原生层（libhermes.so、libreactnativejni.so 以及 Java 侧对 `java.util.function`、
 * `android.view.RenderNode` 等 API 21+ 符号的依赖）**无法在 API 15 上加载**，
 * 这是 ABI 与运行时的硬限制，不是配置项可以绕过的。
 *
 * 因此本档案的作用不是"让它跑起来"，而是：
 *  1. 真实识别这台设备（型号 / 硬件版本 / 软件版本 / 系统版本都能对上）；
 *  2. 命中后**主动降级**布局与性能预算，让它在「能装上的形态」下尽量可用；
 *  3. 给出**明确的可读提示**，而不是白屏、闪退或无限转圈——
 *     静默失败是这类老设备上最糟的用户体验。
 *
 * 判定同时接受 `ro.product.model`（ideatv40E31Y）与 `ro.product.device`
 * （E31Y 平台代号），因为不同批次的联想固件上报字段不完全一致。
 */

/** 该设备的硬性运行约束，供布局 / 性能 / 提示三处共用 */
export interface LegacyTvProfile {
  /** 稳定标识，用于持久化与埋点 */
  id: string;
  /** 面向用户的型号名 */
  model: string;
  /** 应用内展示的中文机型描述 */
  displayName: string;
  /** 是否被判定为「无法运行 RN 原生层」的旧版 Android */
  unsupportedRuntime: boolean;
  /** 布局应使用的紧凑标尺（1GB 内存机型按小屏电视收紧） */
  compactLayout: boolean;
  /** 建议同时长按 / 连点等交互阈值（低性能设备延长防抖） */
  interactionDebounceMs: number;
  /** 允许的最大并发图片请求（1GB 内存下防止 OOM） */
  maxConcurrentImages: number;
  /** 是否禁用列表动画与毛玻璃等重特效 */
  reduceMotion: boolean;
}

/** 已登记的联想电视硬件档案 */
const LENOVO_E31Y: LegacyTvProfile = {
  id: "lenovo-ideatv40e31y",
  model: "ideatv40E31Y",
  displayName: "联想智能电视 40E31Y",
  // API 15 < RN 0.74 要求的 API 21，标记为不可运行原生层
  unsupportedRuntime: true,
  compactLayout: true,
  // Cortex-A9 双核 + 1GB 内存：连点防抖放宽到 520ms
  interactionDebounceMs: 520,
  maxConcurrentImages: 3,
  reduceMotion: true,
};

/** 判断某个型号字符串是否属于该机型的已知别名 */
const isLenovoE31Y = (value: string): boolean => {
  if (!value) return false;
  const v = value.trim().toUpperCase();
  // ideatv40E31Y / 40E31Y / E31Y / H-E31Y-1 平台代号
  return /IDEATV\s*40\s*E31Y|40E31Y|^E31Y$|H-E31Y/.test(v);
};

/** 读取 Platform.constants 中的型号字段（各平台字段名不一致） */
const readModelCandidates = (): string[] => {
  const constants: any = (Platform as any)?.constants ?? {};
  const build: any = constants.Build ?? {};
  return [
    constants.Model,
    constants.model,
    constants.Device,
    constants.device,
    constants.Product,
    constants.product,
    build.MODEL,
    build.DEVICE,
    build.PRODUCT,
  ]
    .map((v) => (v == null ? "" : String(v)))
    .filter(Boolean);
};

/** 读取 Android SDK 版本号；非 Android 或取不到时返回 0 */
export const getAndroidApiLevel = (): number => {
  if (String((Platform as any)?.OS ?? "").toLowerCase() !== "android") return 0;
  const constants: any = (Platform as any)?.constants ?? {};
  const build: any = constants.Build ?? {};
  const raw =
    constants.Version ??
    constants.version ??
    build.VERSION?.SDK_INT ??
    constants.systemVersion ??
    constants.osVersion;
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * 解析当前设备档案。
 * 只在**命中已知机型**时返回档案；未知设备返回 null，
 * 保持既有「通用大屏适配」路径完全不变。
 */
export const detectLegacyTvProfile = (): LegacyTvProfile | null => {
  const candidates = readModelCandidates();
  if (!candidates.some(isLenovoE31Y)) return null;
  return LENOVO_E31Y;
};

/** 是否命中联想 40E31Y（不区分是否可运行） */
export const isLenovoIdeatv40E31Y = (): boolean => detectLegacyTvProfile() !== null;

/**
 * 当前设备是否**无法运行本应用的原生层**。
 *
 * 判据是 API < 21 且非 Web —— 这一条本身就覆盖了 Android 4.0.4，
 * 不依赖型号是否被识别；型号判定的作用是提供更精确的中文提示。
 * Web 端（react-native-web）不受此限，必须排除。
 */
export const isUnsupportedAndroidRuntime = (): boolean => {
  const os = String((Platform as any)?.OS ?? "").toLowerCase();
  if (os === "web") return false;
  const api = getAndroidApiLevel();
  return api > 0 && api < 21;
};

/** 设备能力的统一查询入口：未知设备返回默认值，保证调用方无需判空 */
export const DeviceProfile = {
  get(): LegacyTvProfile | null {
    return detectLegacyTvProfile();
  },

  /** 紧凑布局标尺是否启用（1GB 内存 / 小屏电视） */
  useCompactLayout(): boolean {
    return detectLegacyTvProfile()?.compactLayout === true;
  },

  /** 交互防抖阈值（毫秒），默认沿用通用 TV 值 */
  getInteractionDebounce(): number {
    return detectLegacyTvProfile()?.interactionDebounceMs ?? 300;
  },

  /** 并发图片数上限，默认宽松 */
  getMaxConcurrentImages(): number {
    return detectLegacyTvProfile()?.maxConcurrentImages ?? 8;
  },

  /** 是否关闭动画等重特效 */
  shouldReduceMotion(): boolean {
    return detectLegacyTvProfile()?.reduceMotion === true;
  },

  /** 面向用户的一行机型说明；未命中返回空串 */
  describe(): string {
    const p = detectLegacyTvProfile();
    if (!p) return "";
    const size = Dimensions.get("window");
    return `${p.displayName}（${Math.round(size.width)}×${Math.round(size.height)}）`;
  },
};
