/**
 * 更新诊断日志测试（v2.8.1 更新引擎 v3）。
 */
import {
  clearDiagnostics,
  formatDiagnosticEntry,
  formatDiagnostics,
  formatEta,
  formatSpeed,
  getDiagnostics,
  recordDiagnostic,
} from "@/services/updateDiagnostics";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

describe("updateDiagnostics 格式化", () => {
  it("formatSpeed：B/s、KB/s、MB/s 分档", () => {
    expect(formatSpeed(0)).toBe("0 B/s");
    expect(formatSpeed(-10)).toBe("0 B/s");
    expect(formatSpeed(Number.NaN)).toBe("0 B/s");
    expect(formatSpeed(900)).toBe("900 B/s");
    expect(formatSpeed(320 * 1024)).toBe("320 KB/s");
    expect(formatSpeed(1.4 * 1024 * 1024)).toBe("1.4 MB/s");
  });

  it("formatEta：秒 / 分秒 / 小时分，未知返回空串", () => {
    expect(formatEta(0)).toBe("");
    expect(formatEta(-5)).toBe("");
    expect(formatEta(Number.NaN)).toBe("");
    expect(formatEta(45)).toBe("45 秒");
    expect(formatEta(65)).toBe("1 分 5 秒");
    expect(formatEta(120)).toBe("2 分");
    expect(formatEta(3720)).toBe("1 小时 2 分");
  });

  it("formatDiagnosticEntry 带时间、级别标记与消息", () => {
    const ts = new Date(2026, 11, 21, 9, 5, 7).getTime();
    const info = formatDiagnosticEntry({ ts, phase: "check", level: "info", message: "开始检查" });
    expect(info).toBe("09:05:07 · 开始检查");
    expect(
      formatDiagnosticEntry({ ts, phase: "source", level: "warn", message: "换源" }),
    ).toBe("09:05:07 ! 换源");
    expect(
      formatDiagnosticEntry({ ts, phase: "verify", level: "error", message: "校验失败" }),
    ).toBe("09:05:07 ✕ 校验失败");
  });
});

describe("updateDiagnostics 环形缓冲", () => {
  beforeEach(async () => {
    await clearDiagnostics();
  });

  it("记录后可读取最近 N 条，并格式化为字符串数组", () => {
    recordDiagnostic("check", "第一轮检查");
    recordDiagnostic("manifest", "清单命中", "warn");
    recordDiagnostic("download", "下载失败", "error");
    const all = getDiagnostics();
    expect(all.length).toBe(3);
    expect(all.map((e) => e.phase)).toEqual(["check", "manifest", "download"]);
    expect(getDiagnostics(2).map((e) => e.message)).toEqual(["清单命中", "下载失败"]);
    const lines = formatDiagnostics(all);
    expect(lines.length).toBe(3);
    expect(lines[0]).toContain("第一轮检查");
    expect(lines[2]).toContain("✕ 下载失败");
  });

  it("超过上限后只保留最近 80 条", () => {
    for (let i = 0; i < 100; i += 1) recordDiagnostic("download", `条目 ${i}`);
    const all = getDiagnostics();
    expect(all.length).toBe(80);
    expect(all[0].message).toBe("条目 20");
    expect(all[79].message).toBe("条目 99");
  });
});
