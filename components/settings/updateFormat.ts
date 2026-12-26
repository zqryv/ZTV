/**
 * 更新面板的纯展示逻辑（v2.8.1）。
 *
 * 单独抽出成不依赖 React / RN 的纯函数，理由有两个：
 *  1) 更新面板最容易出现「有数据但文案算错」—— 上次检查时间显示成
 *     `Invalid Date`、构建时间为空时显示 `NaN`、检查中与已是最新版本
 *     抢同一行。这些都能用单测钉住；
 *  2) `UpdateSection` 里塞满 if/else 会盖住真正的焦点与开关逻辑。
 */

/** 毫秒时间戳 → 人话（刚刚 / N 分钟前 / N 小时前 / 日期） */
export function formatUpdateTime(value: number | string | null | undefined, fallback = "—"): string {
  if (value === null || value === undefined || value === "") return fallback;

  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms) || ms <= 0) return fallback;

  const diff = Date.now() - ms;
  // 时钟回拨（设备时间被改）时不要显示「-3 分钟前」，直接给日期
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

/** 检查状态 → 一行结论 + 配色（优先级：进行中 > 失败 > 有更新 > 最新） */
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
  if (input.isLatestVersion) {
    return { text: "已是最新版本", tone: "ok" };
  }
  return { text: "尚未检查", tone: "normal" };
}

/** 自动检查开关的副标题：讲清「什么时候检查」，而不是只说「开 / 关」 */
export function describeAutoCheck(enabled: boolean, intervalMs: number): string {
  if (!enabled) return "已关闭，App 不会主动访问更新服务器";
  const hours = Math.max(1, Math.round(intervalMs / (60 * 60 * 1000)));
  return `每 ${hours} 小时静默检查一次，回到前台时补检`;
}

/** 「国内更新」开关的副标题（参考 v2rayN 的国内更新选项） */
export function describeDomesticUpdate(enabled: boolean): string {
  if (enabled) return "已开启：只走自有 Pages 与国内加速镜像，跳过 GitHub 直连，国内下载更快";
  return "已关闭：自动选择线路（自有 Pages、国内镜像与 GitHub 直连均参与）";
}
