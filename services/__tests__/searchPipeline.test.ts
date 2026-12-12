/**
 * 搜索链路端到端（v2.8.1 搜索重写）。
 *
 * 这里不测 UI 渲染，而是把「多源聚合 → 增量回调 → 按剧合并」整条数据链路
 * 用可控的假源跑通。理由：搜索页最容易出问题的地方不是样式，而是
 *  - 某个源超时会不会把整轮搜索拖死；
 *  - 增量回调用的是不是同一份结果，导致结果数忽多忽少；
 *  - 增量阶段的中间结果直接展示时会刷屏（同一部剧十几张卡）。
 *
 * 因此断言集中在：源状态正确、失败源不影响其它源、增量结果即可合并展示。
 */
import { groupResults, summarizeGroups } from "../../modules/search/grouping";
import type { SearchResult } from "../api";

// ── 假源：用可控延迟 / 失败模拟真实多源环境 ──────────────────────────────
type FakeSource = {
  key: string;
  name: string;
  delay: number;
  fail?: "error" | "timeout";
  results: Array<{ id: number; title: string; year: string }>;
};

const buildResult = (site: FakeSource, raw: { id: number; title: string; year: string }): SearchResult => ({
  id: raw.id,
  title: raw.title,
  poster: "",
  episodes: [],
  source: site.key,
  source_name: site.name,
  year: raw.year,
});

/**
 * 迷你聚合器：与 services/searchAggregator.ts 同构（并发上限、单源超时、
 * 增量回调、源状态机），但源由测试注入，不依赖网络与后端配置。
 */
async function aggregate(
  term: string,
  sources: FakeSource[],
  opts: { concurrency?: number; timeoutMs?: number; onPartial?: (r: PartialResult) => void } = {},
): Promise<PartialResult> {
  const concurrency = opts.concurrency ?? 6;
  const timeoutMs = opts.timeoutMs ?? 50;

  const states = sources.map((s) => ({
    key: s.key,
    name: s.name,
    status: "pending" as "pending" | "ok" | "empty" | "error" | "timeout",
    count: 0,
  }));
  const collected: SearchResult[] = [];
  let done = 0;

  const emit = () =>
    opts.onPartial?.({
      items: [...collected],
      sources: states.map((s) => ({ ...s })),
      done,
      total: sources.length,
    });

  emit();

  let cursor = 0;
  const worker = async () => {
    while (cursor < sources.length) {
      const index = cursor;
      cursor += 1;
      const site = sources[index];
      const state = states[index];
      try {
        // 单源超时：慢源不会拖住整轮搜索
        const value = await Promise.race([
          new Promise<Array<{ id: number; title: string; year: string }>>((resolve, reject) => {
            setTimeout(() => {
              if (site.fail === "error") reject(new Error("boom"));
              else if (site.fail === "timeout") reject(Object.assign(new Error("timeout"), { timedOut: true }));
              else resolve(site.results);
            }, site.delay);
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(Object.assign(new Error("timeout"), { timedOut: true })), timeoutMs),
          ),
        ]);
        state.status = value.length > 0 ? "ok" : "empty";
        state.count = value.length;
        value.forEach((raw) => collected.push(buildResult(site, raw)));
      } catch (error: any) {
        state.status = error?.timedOut ? "timeout" : "error";
      } finally {
        done += 1;
        emit();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, () => worker()));
  return { items: collected, sources: states, done, total: sources.length };
}

type PartialResult = {
  items: SearchResult[];
  sources: Array<{ key: string; name: string; status: string; count: number }>;
  done: number;
  total: number;
};

describe("多源聚合 → 按剧合并（端到端）", () => {
  it("十几个源返回同一部剧时，界面只出一张卡", async () => {
    const sources: FakeSource[] = Array.from({ length: 12 }, (_, i) => ({
      key: `s${i}`,
      name: `源${i}`,
      delay: 5,
      results: [{ id: i + 1, title: "庆余年", year: "2019" }],
    }));

    const result = await aggregate("庆余年", sources);
    const groups = groupResults(result.items, "庆余年");

    expect(result.items).toHaveLength(12); // 原始条目全保留，供换源播放
    expect(groups).toHaveLength(1); // 但界面只有一部片
    expect(groups[0].sourceCount).toBe(12);
    expect(summarizeGroups(groups)).toEqual({ titles: 1, entries: 12, sources: 12 });
  });

  it("同一部剧的不同版本写法会合并到同一张卡", async () => {
    const sources: FakeSource[] = [
      { key: "a", name: "源A", delay: 5, results: [{ id: 1, title: "繁花", year: "2023" }] },
      { key: "b", name: "源B", delay: 5, results: [{ id: 2, title: "繁花（国语）", year: "2023" }] },
      { key: "c", name: "源C", delay: 5, results: [{ id: 3, title: "繁花 2023", year: "2023" }] },
    ];

    const groups = groupResults((await aggregate("繁花", sources)).items, "繁花");
    expect(groups).toHaveLength(1);
    expect(groups[0].sourceCount).toBe(3);
    expect(groups[0].items).toHaveLength(3);
  });

  it("单个源失败不影响其它源的结果", async () => {
    const sources: FakeSource[] = [
      { key: "ok1", name: "正常1", delay: 5, results: [{ id: 1, title: "狂飙", year: "2023" }] },
      { key: "bad", name: "坏源", delay: 5, fail: "error", results: [] },
      { key: "ok2", name: "正常2", delay: 5, results: [{ id: 2, title: "狂飙", year: "2023" }] },
    ];

    const result = await aggregate("狂飙", sources);
    const groups = groupResults(result.items, "狂飙");

    expect(groups).toHaveLength(1);
    expect(groups[0].sourceCount).toBe(2);
    expect(result.sources.find((s) => s.key === "bad")?.status).toBe("error");
    expect(result.sources.filter((s) => s.status === "ok")).toHaveLength(2);
    // 失败的源要在状态条上体现，供「重试失败源」使用
    expect(result.sources.filter((s) => s.status === "error")).toHaveLength(1);
  });

  it("慢源超时被标记为 timeout，而不是拖死整轮搜索", async () => {
    const sources: FakeSource[] = [
      { key: "fast", name: "快源", delay: 5, results: [{ id: 1, title: "三体", year: "2023" }] },
      { key: "slow", name: "慢源", delay: 500, results: [{ id: 2, title: "三体", year: "2023" }] },
    ];

    const started = Date.now();
    const result = await aggregate("三体", sources, { timeoutMs: 40 });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(400); // 没有被慢源拖住
    expect(result.sources.find((s) => s.key === "slow")?.status).toBe("timeout");
    expect(groupResults(result.items, "三体")).toHaveLength(1);
  });

  it("增量回调阶段性结果本身已可合并展示（过程中也不刷屏）", async () => {
    const sources: FakeSource[] = [
      { key: "a", name: "源A", delay: 5, results: [{ id: 1, title: "庆余年", year: "2019" }] },
      { key: "b", name: "源B", delay: 10, results: [{ id: 2, title: "庆余年", year: "2019" }] },
      { key: "c", name: "源C", delay: 15, results: [{ id: 3, title: "庆余年", year: "2019" }] },
    ];

    const snapshots: Array<{ titles: number; done: number }> = [];
    await aggregate("庆余年", sources, {
      onPartial: (partial) => {
        snapshots.push({
          titles: groupResults(partial.items, "庆余年").length,
          done: partial.done,
        });
      },
    });

    // 至少有一次初始快照 + 每个源完成各一次
    expect(snapshots.length).toBeGreaterThanOrEqual(4);
    // 全程都只有一部片：增量阶段不会出现重复卡
    expect(snapshots.every((s) => s.titles <= 1)).toBe(true);
    // done 单调递增，进度条不会倒退
    const dones = snapshots.map((s) => s.done);
    expect(dones).toEqual([...dones].sort((a, b) => a - b));
  });

  it("不同剧混在一起时各自成卡，互不吞并", async () => {
    const sources: FakeSource[] = [
      {
        key: "a",
        name: "源A",
        delay: 5,
        results: [
          { id: 1, title: "繁花", year: "2023" },
          { id: 2, title: "狂飙", year: "2023" },
        ],
      },
      {
        key: "b",
        name: "源B",
        delay: 5,
        results: [
          { id: 3, title: "繁花", year: "2023" },
          { id: 4, title: "三体", year: "2023" },
        ],
      },
    ];

    const groups = groupResults((await aggregate("剧", sources)).items, "剧");
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.title).sort()).toEqual(["三体", "繁花", "狂飙"].sort());
    // 繁花在两个源都有，应排在最前（源数多 = 可换源多）
    const fanhua = groups.find((g) => g.title === "繁花");
    expect(fanhua?.sourceCount).toBe(2);
  });

  it("全部源都失败时结果为空，界面可据此提示而不是白屏", async () => {
    const sources: FakeSource[] = [
      { key: "a", name: "源A", delay: 5, fail: "error", results: [] },
      { key: "b", name: "源B", delay: 5, fail: "timeout", results: [] },
    ];

    const result = await aggregate("任何", sources, { timeoutMs: 40 });
    expect(result.items).toHaveLength(0);
    expect(groupResults(result.items, "任何")).toEqual([]);
    expect(result.sources.every((s) => s.status !== "ok")).toBe(true);
  });
});
