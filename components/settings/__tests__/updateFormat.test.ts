/**
 * 更新面板展示逻辑（v2.8.1）。
 *
 * 这些断言来自实际踩过的坑：
 *  - 构建时间为空 / 非法时曾显示 "Invalid Date"；
 *  - 检查中与「已是最新版本」曾抢同一行，用户看到「正在检查… 已是最新版本」；
 *  - 开关关闭后副标题仍写「每 12 小时检查」，与开关状态自相矛盾。
 */
import {
  formatUpdateTime,
  describeCheckResult,
  describeAutoCheck,
} from "../updateFormat";

describe("formatUpdateTime", () => {
  const NOW = new Date("2026-03-01T12:00:00Z").getTime();

  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("空值与非法值回落到 fallback，不出现 Invalid Date / NaN", () => {
    expect(formatUpdateTime(null, "尚未检查")).toBe("尚未检查");
    expect(formatUpdateTime(undefined, "尚未检查")).toBe("尚未检查");
    expect(formatUpdateTime("", "尚未检查")).toBe("尚未检查");
    expect(formatUpdateTime("not-a-date", "未知")).toBe("未知");
    expect(formatUpdateTime(0, "未知")).toBe("未知");
  });

  it("按时间距离给相对时间", () => {
    expect(formatUpdateTime(NOW - 10 * 1000)).toBe("刚刚");
    expect(formatUpdateTime(NOW - 5 * 60 * 1000)).toBe("5 分钟前");
    expect(formatUpdateTime(NOW - 3 * 60 * 60 * 1000)).toBe("3 小时前");
    expect(formatUpdateTime(NOW - 2 * 24 * 60 * 60 * 1000)).toBe("2 天前");
  });

  it("超过一周给绝对日期", () => {
    const out = formatUpdateTime(NOW - 30 * 24 * 60 * 60 * 1000);
    expect(out).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("设备时钟回拨（未来时间）时不显示负数，直接给日期", () => {
    const out = formatUpdateTime(NOW + 60 * 60 * 1000);
    // 关键是不能出现「-1 小时前」这种负数相对时间
    expect(out).not.toMatch(/^-\d/);
    expect(out).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("字符串形式的时间戳同样可用（构建时间来自 build-info.json）", () => {
    const iso = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
    expect(formatUpdateTime(iso)).toBe("2 小时前");
  });
});

describe("describeCheckResult", () => {
  const base = {
    checking: false,
    error: null as string | null,
    updateAvailable: false,
    isLatestVersion: false,
    remoteVersion: "",
  };

  it("检查中优先于其它状态，避免两句话同屏", () => {
    expect(describeCheckResult({ ...base, checking: true, isLatestVersion: true })).toEqual({
      text: "正在检查…",
      tone: "warn",
    });
  });

  it("失败时展示具体原因，而不是一句「检查失败」", () => {
    const out = describeCheckResult({ ...base, error: "网络不可用" });
    expect(out.text).toBe("网络不可用");
    expect(out.tone).toBe("error");
  });

  it("有更新时带出版本号", () => {
    const out = describeCheckResult({ ...base, updateAvailable: true, remoteVersion: "2.9.0" });
    expect(out.text).toBe("发现新版本 v2.9.0");
    expect(out.tone).toBe("warn");
  });

  it("已是最新版本", () => {
    const out = describeCheckResult({ ...base, isLatestVersion: true });
    expect(out.text).toBe("已是最新版本");
    expect(out.tone).toBe("ok");
  });

  it("从未检查过时是「尚未检查」，不能误报为最新", () => {
    expect(describeCheckResult(base)).toEqual({ text: "尚未检查", tone: "normal" });
  });
});

describe("describeAutoCheck", () => {
  const HOUR = 60 * 60 * 1000;

  it("关闭时明确说明不会再访问服务器", () => {
    const text = describeAutoCheck(false, 12 * HOUR);
    expect(text).toContain("关闭");
    expect(text).not.toContain("小时");
  });

  it("开启时把间隔换算成小时并说明回前台补检", () => {
    const text = describeAutoCheck(true, 12 * HOUR);
    expect(text).toContain("每 12 小时");
    expect(text).toContain("回到前台");
  });

  it("间隔小于一小时也至少显示 1 小时，不出现「每 0 小时」", () => {
    expect(describeAutoCheck(true, 60 * 1000)).toContain("每 1 小时");
  });
});
