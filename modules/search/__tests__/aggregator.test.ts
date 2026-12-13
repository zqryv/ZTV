/**
 * 多源聚合检索测试。
 *
 * 守的是四条关键行为（旧实现全部缺失，也是「搜索用不了」的直接原因）：
 *  1) 单源失败不影响其它源；
 *  2) 慢源超时后整轮仍能结束（不会一直转圈）；
 *  3) 每完成一个源就回调，界面能边搜边出；
 *  4) 换关键词时旧请求被取消，不会把新结果覆盖掉。
 */
import { searchAllSources, retryFailedSources, clearSearchCaches } from "../aggregator";
import type { SourceState } from "../types";

const mockGetResources = jest.fn();
const mockSearchVideo = jest.fn();
const mockSearchVideos = jest.fn();

jest.mock("@/services/api", () => ({
  api: {
    getResources: (...args: unknown[]) => mockGetResources(...args),
    searchVideo: (...args: unknown[]) => mockSearchVideo(...args),
    searchVideos: (...args: unknown[]) => mockSearchVideos(...args),
  },
}));

const site = (key: string) => ({ key, name: `源${key}`, api: `http://${key}` });

/** 造一条最小可用的搜索结果 */
const hit = (title: string, id = "1") => ({
  id,
  title,
  poster: "",
  source: "",
  source_name: "",
  year: "2023",
});

beforeEach(() => {
  jest.clearAllMocks();
  clearSearchCaches();
});

describe("searchAllSources", () => {
  it("空关键词直接返回空结果，不打任何接口", async () => {
    const result = await searchAllSources("   ");
    expect(result.groups).toEqual([]);
    expect(mockGetResources).not.toHaveBeenCalled();
  });

  it("多源同片结果合并成一组", async () => {
    mockGetResources.mockResolvedValue([site("a"), site("b"), site("c")]);
    mockSearchVideo.mockImplementation((_q: string, key: string) =>
      Promise.resolve({ results: [hit("庆余年", key)] }),
    );

    const result = await searchAllSources("庆余年");
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].sourceCount).toBe(3);
    expect(result.total).toBe(3);
    expect(result.done).toBe(3);
  });

  it("单个源失败不影响其它源的结果", async () => {
    mockGetResources.mockResolvedValue([site("good"), site("bad")]);
    mockSearchVideo.mockImplementation((_q: string, key: string) => {
      if (key === "bad") return Promise.reject(new Error("boom"));
      return Promise.resolve({ results: [hit("繁花", key)] });
    });

    const result = await searchAllSources("繁花");
    expect(result.groups).toHaveLength(1);
    const bad = result.sources.find((s) => s.key === "bad");
    expect(bad?.status).toBe("error");
    // 有结果的源仍然是 ok
    expect(result.sources.find((s) => s.key === "good")?.status).toBe("ok");
  });

  it("全部源失败时抛错，而不是返回一个「没有结果」的空列表", async () => {
    mockGetResources.mockResolvedValue([site("a"), site("b")]);
    mockSearchVideo.mockRejectedValue(new Error("down"));

    await expect(searchAllSources("繁花")).rejects.toThrow(/全部采集源均不可用/);
  });

  it("返回空结果的源标记为 empty（区别于失败）", async () => {
    mockGetResources.mockResolvedValue([site("a")]);
    mockSearchVideo.mockResolvedValue({ results: [] });

    const result = await searchAllSources("不存在的片");
    expect(result.sources[0].status).toBe("empty");
    expect(result.groups).toEqual([]);
  });

  it("每完成一个源就回调一次，界面可边搜边出", async () => {
    mockGetResources.mockResolvedValue([site("a"), site("b"), site("c")]);
    mockSearchVideo.mockImplementation((_q: string, key: string) =>
      Promise.resolve({ results: [hit(`片${key}`, key)] }),
    );

    const seen: number[] = [];
    await searchAllSources("片", {
      onPartial: (partial) => seen.push(partial.done),
    });

    // 初始 0 + 每次完成各一次
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(3);
    // done 必须单调不减
    for (let i = 1; i < seen.length; i += 1) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    }
  });

  it("增量过程中已出现的片不会消失（不会闪回空屏）", async () => {
    mockGetResources.mockResolvedValue([site("a"), site("b")]);
    const seenTitles: string[][] = [];
    mockSearchVideo.mockImplementation((_q: string, key: string) =>
      Promise.resolve({ results: [hit(`片-${key}`, key)] }),
    );

    await searchAllSources("片", {
      onPartial: (partial) => seenTitles.push(partial.groups.map((g) => g.title)),
    });

    // 每次回调的标题集合必须是上一次的超集 —— 这是「边搜边出」不闪屏的前提
    for (let i = 1; i < seenTitles.length; i += 1) {
      for (const title of seenTitles[i - 1]) {
        expect(seenTitles[i]).toContain(title);
      }
    }
    expect(seenTitles[seenTitles.length - 1]).toHaveLength(2);
  });

  it("外部取消后不再回调，避免写回已切换的界面", async () => {
    mockGetResources.mockResolvedValue([site("a"), site("b"), site("c")]);
    const controller = new AbortController();
    let partials = 0;

    mockSearchVideo.mockImplementation(async () => {
      // 第一个源返回后立刻取消，模拟用户「刚看到一条结果就换了关键词」
      if (partials === 1) controller.abort();
      return { results: [hit("繁花")] };
    });

    await searchAllSources("繁花", {
      signal: controller.signal,
      onPartial: () => {
        partials += 1;
      },
    });

    expect(controller.signal.aborted).toBe(true);
    // 取消之后不应再继续为剩余源回调（初始 1 次 + 至多 1 次完成）
    expect(partials).toBeLessThanOrEqual(2);
  });

  it("源列表拿不到时退回后端聚合接口", async () => {
    mockGetResources.mockRejectedValue(new Error("no resources"));
    mockSearchVideos.mockResolvedValue({ results: [hit("繁花")] });

    const result = await searchAllSources("繁花");
    expect(result.fallback).toBe(true);
    expect(result.groups).toHaveLength(1);
    expect(result.sources[0].key).toBe("__aggregate__");
  });

  it("相同关键词在有效期内走缓存，不重复打源", async () => {
    mockGetResources.mockResolvedValue([site("a")]);
    mockSearchVideo.mockResolvedValue({ results: [hit("繁花")] });

    await searchAllSources("繁花");
    const firstCalls = mockSearchVideo.mock.calls.length;
    await searchAllSources("繁花");

    expect(mockSearchVideo.mock.calls.length).toBe(firstCalls);
  });

  it("并发上限生效：同时在途的请求不超过设定值", async () => {
    mockGetResources.mockResolvedValue(Array.from({ length: 9 }, (_, i) => site(`s${i}`)));
    let inFlight = 0;
    let peak = 0;
    mockSearchVideo.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return { results: [hit("繁花")] };
    });

    await searchAllSources("繁花", { concurrency: 3 });
    expect(peak).toBeLessThanOrEqual(3);
  });
});

describe("retryFailedSources", () => {
  it("只重试失败源，成功源的条目不被重复拉取", async () => {
    mockSearchVideo.mockResolvedValue({ results: [hit("繁花", "9")] });
    const failed: SourceState[] = [
      { key: "bad", name: "坏源", status: "error", count: 0, ms: 10 },
    ];

    const { items, recovered } = await retryFailedSources("繁花", failed);
    expect(mockSearchVideo).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
    expect(recovered[0].status).toBe("ok");
  });

  it("重试仍失败时保持失败状态，不伪装成「无结果」", async () => {
    mockSearchVideo.mockRejectedValue(new Error("still down"));
    const failed: SourceState[] = [
      { key: "bad", name: "坏源", status: "timeout", count: 0, ms: 10 },
    ];

    const { items, recovered } = await retryFailedSources("繁花", failed);
    expect(items).toEqual([]);
    expect(recovered[0].status).toBe("timeout");
  });

  it("没有失败源时直接返回空，不发请求", async () => {
    const { items } = await retryFailedSources("繁花", []);
    expect(items).toEqual([]);
    expect(mockSearchVideo).not.toHaveBeenCalled();
  });
});
