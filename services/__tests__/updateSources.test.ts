/**
 * 下载源健康度与调度打分测试（v2.8.1 更新引擎 v3）。
 */
import {
  DEFAULT_SPEED_BPS,
  FATAL_COOLDOWN_MS,
  TIMEOUT_COOLDOWN_MS,
  getSourceHealthSnapshot,
  hostOfUrl,
  nextHealthOnFailure,
  nextHealthOnSuccess,
  noteSourceFailure,
  rankUrlsByHealth,
  resetSourceHealth,
  resetTransientCooldowns,
  sourceScore,
  type SourceHealthMap,
} from "@/services/updateSources";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

const URL_A = "https://zqryv.github.io/ZTV/downloads/a.apk";
const URL_B = "https://ghproxy.net/https://github.com/zqryv/ZTV/releases/download/v2.8.1/a.apk";
const URL_C = "https://ghfast.top/https://github.com/zqryv/ZTV/releases/download/v2.8.1/a.apk";

describe("updateSources 纯函数", () => {
  it("hostOfUrl 解析正常 URL 与异常输入", () => {
    expect(hostOfUrl(URL_A)).toBe("zqryv.github.io");
    expect(hostOfUrl(URL_B)).toBe("ghproxy.net");
    expect(hostOfUrl("not-a-url")).toBe("not-a-url");
    expect(hostOfUrl("")).toBe("");
  });

  it("sourceScore：未知速度用默认值，失败按 0.5^failStreak 衰减，冷却中为 0", () => {
    const now = 1_000_000;
    expect(sourceScore(undefined, now)).toBe(DEFAULT_SPEED_BPS);
    expect(
      sourceScore({ speedBps: 400_000, failStreak: 0, cooldownUntil: 0, lastOkAt: 0 }, now),
    ).toBe(400_000);
    expect(
      sourceScore({ speedBps: 400_000, failStreak: 1, cooldownUntil: 0, lastOkAt: 0 }, now),
    ).toBe(200_000);
    expect(
      sourceScore({ speedBps: 400_000, failStreak: 2, cooldownUntil: 0, lastOkAt: 0 }, now),
    ).toBe(100_000);
    // 冷却中无论速度多高都得 0 分
    expect(
      sourceScore(
        { speedBps: 900_000, failStreak: 0, cooldownUntil: now + 1000, lastOkAt: 0 },
        now,
      ),
    ).toBe(0);
  });

  it("nextHealthOnSuccess：首次用实测速度，之后 EWMA 平滑并清空失败计数", () => {
    const first = nextHealthOnSuccess(undefined, { bytes: 256 * 1024, ms: 1000, now: 100 });
    expect(first.speedBps).toBe(256 * 1024);
    expect(first.failStreak).toBe(0);
    expect(first.cooldownUntil).toBe(0);
    expect(first.lastOkAt).toBe(100);

    const prev = { speedBps: 256 * 1024, failStreak: 3, cooldownUntil: 999, lastOkAt: 50 };
    const second = nextHealthOnSuccess(prev, { bytes: 512 * 1024, ms: 1000, now: 200 });
    // 0.6 * 256K + 0.4 * 512K = 358.4K
    expect(second.speedBps).toBe(Math.round(256 * 1024 * 0.6 + 512 * 1024 * 0.4));
    expect(second.failStreak).toBe(0);
    expect(second.cooldownUntil).toBe(0);
    expect(second.lastOkAt).toBe(200);
  });

  it("nextHealthOnFailure：fatal 冷却 10 分钟，timeout 指数退避，transient 连续 2 次才冷却", () => {
    const now = 10_000;
    const fatal = nextHealthOnFailure(
      { speedBps: 300_000, failStreak: 0, cooldownUntil: 0, lastOkAt: 1 },
      { kind: "fatal", message: "404", now },
    );
    expect(fatal.failStreak).toBe(1);
    expect(fatal.cooldownUntil).toBe(now + FATAL_COOLDOWN_MS);
    expect(fatal.speedBps).toBe(180_000);
    expect(fatal.lastError).toBe("404");
    expect(fatal.lastKind).toBe("fatal");

    const timeout1 = nextHealthOnFailure(undefined, { kind: "timeout", now });
    expect(timeout1.cooldownUntil).toBe(now + TIMEOUT_COOLDOWN_MS);
    const timeout2 = nextHealthOnFailure(timeout1, { kind: "timeout", now });
    expect(timeout2.cooldownUntil).toBe(now + TIMEOUT_COOLDOWN_MS * 2);
    const timeout3 = nextHealthOnFailure(timeout2, { kind: "timeout", now });
    expect(timeout3.cooldownUntil).toBe(now + TIMEOUT_COOLDOWN_MS * 4);
    // 连续超时上限 10 分钟
    let acc = timeout3;
    for (let i = 0; i < 10; i += 1) {
      acc = nextHealthOnFailure(acc, { kind: "timeout", now });
    }
    expect(acc.cooldownUntil).toBe(now + 10 * 60 * 1000);

    // transient 第一次不冷却（允许就地重试），第二次才冷却 20 秒
    const t1 = nextHealthOnFailure(undefined, { kind: "transient", message: "reset", now });
    expect(t1.cooldownUntil).toBe(0);
    expect(t1.failStreak).toBe(1);
    const t2 = nextHealthOnFailure(t1, { kind: "transient", message: "reset", now });
    expect(t2.cooldownUntil).toBe(now + 20 * 1000);
    expect(t2.failStreak).toBe(2);
  });

  it("rankUrlsByHealth：按速度降序、冷却源排最后、同分保持原顺序", () => {
    const now = 50_000;
    const health: SourceHealthMap = {
      "ghproxy.net": { speedBps: 100_000, failStreak: 0, cooldownUntil: 0, lastOkAt: 1 },
      "ghfast.top": { speedBps: 800_000, failStreak: 0, cooldownUntil: 0, lastOkAt: 1 },
      "zqryv.github.io": { speedBps: 2_000_000, failStreak: 0, cooldownUntil: now + 10_000, lastOkAt: 1 },
    };
    const ranked = rankUrlsByHealth([URL_A, URL_B, URL_C], health, now);
    expect(ranked).toEqual([URL_C, URL_B, URL_A]);

    // 没有档案的源使用默认速度，按原始顺序稳定排序
    expect(rankUrlsByHealth([URL_A, URL_B, URL_C], {}, now)).toEqual([URL_A, URL_B, URL_C]);
  });

  it("resetTransientCooldowns：只清 timeout/transient 冷却，保留 fatal 的 10 分钟冷却", async () => {
    await resetSourceHealth();
    noteSourceFailure(URL_B, "timeout", "下载超时（12 秒无响应）");
    noteSourceFailure(URL_C, "fatal", "HTTP 403");
    const before = getSourceHealthSnapshot();
    expect(before["ghproxy.net"]?.cooldownUntil ?? 0).toBeGreaterThan(Date.now());
    expect(before["ghfast.top"]?.cooldownUntil ?? 0).toBeGreaterThan(Date.now());
    expect(before["ghproxy.net"]?.lastKind).toBe("timeout");

    const cleared = resetTransientCooldowns();
    expect(cleared).toBeGreaterThanOrEqual(1);
    const after = getSourceHealthSnapshot();
    expect(after["ghproxy.net"]?.cooldownUntil).toBe(0);
    expect(after["ghproxy.net"]?.failStreak).toBeLessThanOrEqual(1);
    // fatal 源不被清理，避免续传轮反复踩 403/404 死源
    expect(after["ghfast.top"]?.cooldownUntil ?? 0).toBeGreaterThan(Date.now());
    expect(after["ghfast.top"]?.lastKind).toBe("fatal");
  });

  it("resetSourceHealth 可清空档案", async () => {
    await resetSourceHealth();
  });
});
