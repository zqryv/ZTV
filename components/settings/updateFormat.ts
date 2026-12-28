/**
 * 更新面板纯展示逻辑（v2.8.1 国内优先重建版）。
 * 与 React / RN 解耦，便于单测钉住时间格式化与状态文案。
 */

/** 毫秒时间戳 → 人话（刚刚 / N 分钟前 / N 小时前 / 日期） */
export function formatUpdateTime(value: number | string | null | undefined, fallback = "—"): string {
  if (value === null || value === undefined || value === "") return fallback;

  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms) || ms <= 0) return fallback;

  const diff = Date.now() - ms;
  if (diff < 0) return formatDate(ms);

  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < day * 7) return `${Math.floor(diff / day)} 天前`;
  return formatDate(ms);
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type CheckResultTone = "normal" | "ok" | "warn" | "error";

/** 检查状态 → 一行结论 + 配色 */
export function describeCheckResult(input: {
  checking: boolean;
  error: string | null;
  updateAvailable: boolean;
  isLatestVersion: boolean;
  remoteVersion: string;
}): { text: string; tone: CheckResultTone } {
  if (input.checking) return { text: "正在检查…", tone: "warn" };
  if (input.error) return { text: input.error, tone: "error" };
  if (input.updateAvailable) {
    return {
      text: input.remoteVersion ? `发现新版本 v${input.remoteVersion}` : "发现新版本",
      tone: "warn",
    };
  }
  if (input.isLatestVersion) return { text: "已是最新版本", tone: "ok" };
  return { text: "尚未检查", tone: "normal" };
}

/** 自动检查开关副标题 */
export function describeAutoCheck(enabled: boolean, intervalMs: number): string {
  if (!enabled) return "已关闭，App 不会主动访问更新服务器";
  const hours = Math.max(1, Math.round(intervalMs / (60 * 60 * 1000)));
  return `每 ${hours} 小时静默检查一次，回到前台时补检；国内直连高速更新节点`;
}
