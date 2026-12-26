/**
 * 下载源健康度与调度打分（v2.8.1 更新引擎 v3）。
 *
 * 旧实现每次下载都并发探测全部候选源、只按「响应延迟」排序，然后把全部
 * 并发连接压在最先响应的那个源上 —— 一个「握手快但限速」的镜像会独占
 * 带宽直到单块 85 秒超时。这里改成基于**实测吞吐**的健康档案：
 *
 *  - 每成功下载一块，就用「字节数 ÷ 耗时」更新该源的 EWMA 速度；
 *  - 失败按类型冷却：致命错误（403/404/HTML/忽略 Range）冷却 10 分钟，
 *    超时冷却 90 秒起指数退避，普通抖动首次不冷却（允许就地重试一次）；
 *  - 调度时按「速度 × 失败惩罚」打分，未知速度的源给一个中性默认值，
 *    并按候选顺序打破平局；
 *  - 档案持久化到 AsyncStorage，下次启动 / 下次更新直接跳过已知坏源、
 *    优先用上次快的源，不必再重新探测一遍。
 *
 * 纯函数与存储访问分离，便于单元测试。
 */

/**
 * 延迟加载 AsyncStorage：某些测试环境（未 mock 原生模块）在 import 阶段
 * 就会抛错，这里用 require + try/catch 兜住，存储不可用时退化为内存档案。
 */
function getStorage(): {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
} | null {
  // 解析一次后缓存结果：测试环境 teardown 之后再 require 会抛环境错误
  if (storageResolved) return cachedStorage;
  storageResolved = true;
  try {
    const mod = require("@react-native-async-storage/async-storage");
    const storage = mod?.default ?? mod;
    if (storage && typeof storage.getItem === "function") cachedStorage = storage;
  } catch {
    cachedStorage = null;
  }
  return cachedStorage;
}

let storageResolved = false;
let cachedStorage: {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
} | null = null;

export interface SourceHealth {
  /** EWMA 吞吐（字节/秒）；0 表示尚未测到 */
  speedBps: number;
  /** 连续失败次数 */
  failStreak: number;
  /** 冷却截止时间戳（毫秒）；0 表示不在冷却 */
  cooldownUntil: number;
  /** 最近一次成功时间戳 */
  lastOkAt: number;
  /** 最近一次失败原因（诊断用） */
  lastError?: string;
  /**
   * 最近一次失败的类别（v2.8.1 第十七轮新增）。
   *
   * 冷却必须区分「这个源已经没救了（403/404/HTML 拦截 → fatal）」与
   * 「只是刚才抖了一下 / 超时（timeout / transient）」：后者在浏览器
   * 重试或自动续传轮里应允许重新探测，否则一个 90 秒的超时冷却会让
   * 最快的主源在续传时直接消失，剩下慢/死镜像很快再次失败。
   */
  lastKind?: SourceFailureKind;
}

export type SourceHealthMap = Record<string, SourceHealth>;

export type SourceFailureKind = "fatal" | "timeout" | "transient";

const HEALTH_KEY = "ztv_update_source_health_v1";
const MAX_HOSTS = 24;

/** 未知速度时的中性估计：约 160KB/s（国内可用镜像的常见量级） */
export const DEFAULT_SPEED_BPS = 160 * 1024;

/** 首次致命错误的冷却时长：10 分钟内不再尝试该源（Pages 刚部署完可能短暂 404） */
export const FATAL_COOLDOWN_MS = 10 * 60 * 1000;
/** 超时冷却基数：90 秒，连续超时指数退避，上限 10 分钟 */
export const TIMEOUT_COOLDOWN_MS = 90 * 1000;
const MAX_COOLDOWN_MS = 10 * 60 * 1000;
/** 连续普通失败达到该次数后才冷却，避免一次网络抖动就把可用源踢出 */
const TRANSIENT_COOLDOWN_AFTER = 2;
const TRANSIENT_COOLDOWN_MS = 20 * 1000;

const emptyHealth = (): SourceHealth => ({
  speedBps: 0,
  failStreak: 0,
  cooldownUntil: 0,
  lastOkAt: 0,
});

/** 从 URL 取主机名（与 updateDownloader 的 hostOf 同口径） */
export function hostOfUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    const m = String(url ?? "").match(/^[a-z]+:\/\/([^/]+)/i);
    return m ? m[1] : String(url ?? "").slice(0, 30);
  }
}

/**
 * 调度打分：速度 × 失败惩罚。冷却中的源得 0 分（调度器会直接排除）。
 * 分数相同由调用方按候选顺序打破平局。
 */
export function sourceScore(health: SourceHealth | undefined, now = Date.now()): number {
  const h = health ?? emptyHealth();
  if (h.cooldownUntil > now) return 0;
  const base = h.speedBps > 0 ? h.speedBps : DEFAULT_SPEED_BPS;
  const penalty = Math.pow(0.5, Math.min(h.failStreak, 4));
  return base * penalty;
}

/** 成功完成一块后的健康度更新（EWMA 平滑，避免单次抖动主导排序） */
export function nextHealthOnSuccess(
  prev: SourceHealth | undefined,
  sample: { bytes: number; ms: number; now?: number },
): SourceHealth {
  const now = sample.now ?? Date.now();
  const base = prev ?? emptyHealth();
  const seconds = Math.max(0.05, sample.ms / 1000);
  const measured = Math.max(1, Math.round(sample.bytes / seconds));
  const speedBps =
    base.speedBps > 0 ? Math.round(base.speedBps * 0.6 + measured * 0.4) : measured;
  return {
    speedBps,
    failStreak: 0,
    cooldownUntil: 0,
    lastOkAt: now,
  };
}
/** 兼容旧数据：成功一次后清掉 lastKind（由 safeParse 保留未清理的旧值也无妨） */

/** 失败后的健康度更新：按错误类型决定冷却时长并衰减速度估计 */
export function nextHealthOnFailure(
  prev: SourceHealth | undefined,
  failure: { kind: SourceFailureKind; message?: string; now?: number },
): SourceHealth {
  const now = failure.now ?? Date.now();
  const base = prev ?? emptyHealth();
  const failStreak = Math.min(base.failStreak + 1, 8);
  let cooldownUntil = 0;
  if (failure.kind === "fatal") {
    cooldownUntil = now + FATAL_COOLDOWN_MS;
  } else if (failure.kind === "timeout") {
    cooldownUntil = now + Math.min(MAX_COOLDOWN_MS, TIMEOUT_COOLDOWN_MS * Math.pow(2, failStreak - 1));
  } else if (failStreak >= TRANSIENT_COOLDOWN_AFTER) {
    cooldownUntil = now + TRANSIENT_COOLDOWN_MS;
  }
  return {
    speedBps: Math.round(base.speedBps * 0.6),
    failStreak,
    cooldownUntil,
    lastOkAt: base.lastOkAt,
    lastError: failure.message,
    lastKind: failure.kind,
  };
}

/** 按健康度重排候选（不在冷却期的源按分数降序，冷却中的保持原顺序排在后面） */
export function rankUrlsByHealth(
  urls: string[],
  healthMap: SourceHealthMap,
  now = Date.now(),
): string[] {
  const scored = urls.map((url, index) => {
    const health = healthMap[hostOfUrl(url)];
    const cooling = !!health && health.cooldownUntil > now;
    return { url, index, cooling, score: sourceScore(health, now) };
  });
  scored.sort((a, b) => {
    if (a.cooling !== b.cooling) return a.cooling ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });
  return scored.map((item) => item.url);
}

// ── 持久化与进程内缓存 ────────────────────────────────────────────────────

let cache: SourceHealthMap | null = null;
let loading: Promise<SourceHealthMap> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const safeParse = (raw: string | null): SourceHealthMap => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: SourceHealthMap = {};
    for (const [host, value] of Object.entries(parsed as Record<string, any>)) {
      if (!value || typeof value !== "object") continue;
      out[host] = {
        speedBps: Number(value.speedBps) || 0,
        failStreak: Number(value.failStreak) || 0,
        cooldownUntil: Number(value.cooldownUntil) || 0,
        lastOkAt: Number(value.lastOkAt) || 0,
        lastError: typeof value.lastError === "string" ? value.lastError : undefined,
        lastKind:
          value.lastKind === "fatal" || value.lastKind === "timeout" || value.lastKind === "transient"
            ? value.lastKind
            : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
};

/** 读取持久化健康档案（带进程内缓存；存储不可用时退化为空档案） */
export async function ensureSourceHealthLoaded(): Promise<SourceHealthMap> {
  if (cache) return cache;
  if (!loading) {
    loading = (async () => {
      try {
        const storage = getStorage();
        const raw = storage ? await storage.getItem(HEALTH_KEY) : null;
        cache = safeParse(raw);
      } catch {
        cache = {};
      }
      return cache;
    })();
  }
  const loaded = await loading;
  loading = null;
  return loaded;
}

export function getSourceHealthSnapshot(): SourceHealthMap {
  return cache ?? {};
}

const schedulePersist = (): void => {
  if (persistTimer) return;
  if (!getStorage()) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushSourceHealth();
  }, 400);
  (persistTimer as any)?.unref?.();
};

export async function flushSourceHealth(): Promise<void> {
  if (!cache) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    // 只保留最近有记录的若干个主机，避免档案无限增长
    const entries = Object.entries(cache)
      .sort((a, b) => Math.max(b[1].lastOkAt, b[1].cooldownUntil) - Math.max(a[1].lastOkAt, a[1].cooldownUntil))
      .slice(0, MAX_HOSTS);
    await storage.setItem(HEALTH_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 存储失败只影响下次启动的初始排序，不影响本次下载
  }
}

export function noteSourceSuccess(url: string, bytes: number, ms: number, now = Date.now()): void {
  if (!cache) cache = {};
  const host = hostOfUrl(url);
  cache[host] = nextHealthOnSuccess(cache[host], { bytes, ms, now });
  schedulePersist();
}

export function noteSourceFailure(
  url: string,
  kind: SourceFailureKind,
  message = "",
  now = Date.now(),
): void {
  if (!cache) cache = {};
  const host = hostOfUrl(url);
  cache[host] = nextHealthOnFailure(cache[host], { kind, message, now });
  schedulePersist();
}

/**
 * 清除所有「非致命」冷却与连败计数（v2.8.1 第十七轮新增）。
 *
 * 触发时机：
 *  - 一个分块在多个源上失败、准备进入下一轮重试前；
 *  - updateService 的自动续传轮开始前（配合 ignoreTransientCooldown）。
 *
 * 只清 timeout / transient；fatal（403/404/HTML/忽略 Range）的 10 分钟冷却保留，
 * 避免把已确认失效的镜像重新拉回来拖慢每一轮。返回被清除的主机数，便于诊断。
 */
export function resetTransientCooldowns(now = Date.now()): number {
  if (!cache) return 0;
  let cleared = 0;
  for (const [host, item] of Object.entries(cache)) {
    if (!item) continue;
    const transient =
      item.lastKind !== "fatal" &&
      (item.cooldownUntil > now || item.failStreak > 0 || item.lastKind === "timeout" || item.lastKind === "transient");
    if (!transient) continue;
    const hadCooldown = item.cooldownUntil > 0 || item.failStreak > 0;
    cache[host] = {
      ...item,
      cooldownUntil: 0,
      // 只保留最多 1 次连败用于排序惩罚；再失败会重新进入冷却
      failStreak: Math.min(item.failStreak, 1),
    };
    if (hadCooldown) cleared += 1;
  }
  if (cleared > 0) schedulePersist();
  return cleared;
}

/** 仅测试使用：清空内存与持久化档案 */
export async function resetSourceHealth(): Promise<void> {
  cache = {};
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    await getStorage()?.removeItem(HEALTH_KEY);
  } catch {
    // ignore
  }
}
