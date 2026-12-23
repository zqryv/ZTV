/**
 * 更新链路诊断日志（v2.8.1 更新引擎 v3）。
 *
 * 用户反馈「更新失败 / 更新很慢」时，旧实现只有一句泛化错误，既看不到
 * 当时用了哪个源、速度多少、为什么换源，也无法在电视上把日志导出来。
 * 这里维护一个环形缓冲区（内存 + AsyncStorage 持久化），记录检查更新、
 * 清单获取、选源、换源、校验、安装各阶段的关键事件，供更新弹窗与
 * 「检查更新」页展示，方便用户截图反馈、也方便开发者定位问题。
 */
import Logger from "@/utils/Logger";

const logger = Logger.withTag("UpdateDiagnostics");

/** 延迟加载 AsyncStorage（测试环境未 mock 原生模块时自动退化为内存日志） */
function getStorage(): {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
} | null {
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
const STORAGE_KEY = "ztv_update_diagnostics_v1";
const MAX_ENTRIES = 80;

export type UpdatePhase = "check" | "manifest" | "source" | "download" | "retry" | "verify" | "install";
export type UpdateDiagLevel = "info" | "warn" | "error";

export interface UpdateDiagnosticEntry {
  ts: number;
  phase: UpdatePhase;
  level: UpdateDiagLevel;
  message: string;
}

let entries: UpdateDiagnosticEntry[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(): void {
  if (persistTimer) return;
  if (!getStorage()) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistDiagnostics();
  }, 500);
  (persistTimer as any)?.unref?.();
}

async function persistDiagnostics(): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  try {
    await storage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // 诊断日志写不进去不能影响更新主流程
  }
}

/** 启动时读回上次会话的诊断日志（最多保留 MAX_ENTRIES 条） */
export async function loadDiagnostics(): Promise<void> {
  if (loaded) return;
  if (!loading) {
    loading = (async () => {
      try {
        const storage = getStorage();
        const raw = storage ? await storage.getItem(STORAGE_KEY) : null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            entries = parsed
              .filter((item) => item && typeof item.message === "string")
              .map((item) => ({
                ts: Number(item.ts) || 0,
                phase: (item.phase ?? "check") as UpdatePhase,
                level: (item.level ?? "info") as UpdateDiagLevel,
                message: String(item.message),
              }))
              .slice(-MAX_ENTRIES);
          }
        }
      } catch {
        entries = [];
      }
      loaded = true;
    })();
  }
  await loading;
  loading = null;
}

/** 记录一条诊断事件 */
export function recordDiagnostic(
  phase: UpdatePhase,
  message: string,
  level: UpdateDiagLevel = "info",
): void {
  const entry: UpdateDiagnosticEntry = { ts: Date.now(), phase, level, message };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  loaded = true;
  if (level === "error") logger.error(`[${phase}] ${message}`);
  else if (level === "warn") logger.warn(`[${phase}] ${message}`);
  else logger.info(`[${phase}] ${message}`);
  schedulePersist();
}

export function getDiagnostics(limit = MAX_ENTRIES): UpdateDiagnosticEntry[] {
  return limit > 0 ? entries.slice(-limit) : [...entries];
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

/** 单条诊断格式：`HH:mm:ss [phase] message` */
export function formatDiagnosticEntry(entry: UpdateDiagnosticEntry): string {
  const d = new Date(entry.ts || Date.now());
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const tag = entry.level === "error" ? "✕" : entry.level === "warn" ? "!" : "·";
  return `${time} ${tag} ${entry.message}`;
}

export function formatDiagnostics(list: UpdateDiagnosticEntry[]): string[] {
  return list.map(formatDiagnosticEntry);
}

/** 清空诊断日志（测试或用户主动清理） */
export async function clearDiagnostics(): Promise<void> {
  entries = [];
  loaded = true;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    await getStorage()?.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** 速度格式化：`320 KB/s` / `1.4 MB/s` */
export function formatSpeed(bytesPerSec: number): string {
  const value = Number.isFinite(bytesPerSec) && bytesPerSec > 0 ? bytesPerSec : 0;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB/s`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB/s`;
  return `${Math.round(value)} B/s`;
}

/** 剩余时间格式化：`1 分 20 秒` / `45 秒`；未知返回空串 */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.ceil(seconds % 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
  return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
}
