/**
 * 搜索端到端测试（数据链路层）。
 *
 * 这些用例模拟「用户输入关键词 → 十几个源并发返回 → 界面拿到分组」的完整链路，
 * 用真实的分组/排序逻辑（不 mock），只把网络层替换掉。
 *
 * 它们直接对应旧版最被诟病的三个现象：
 *  1) 同一部片被十几个源刷屏 → 现在只出一张卡，角标显示源数；
 *  2) 一个源卡住整页转圈  → 现在单源超时只标记该源；
 *  3) 结果不分好坏全平铺  → 现在按相关度排序，精确匹配的在最前。
 */
import { searchAllSources, clearSearchCaches } from "../aggregator";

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

/** 造 12 个源，全部返回「庆余年」但写法各异 */
const twelveSourcesOfSameShow = () => {
  const titles = [
    "庆余年",
    "庆余年 第二季",
    "庆余年（第二季）",
    "庆余年 国语",
    "庆余年【高清】",
    "庆余年 未删减",
    "庆余年 第2季",
    "庆余年 中字",
    "庆余年 蓝光",
    "庆余年 完整版",
    "庆余年 修复版",
    "庆余年 双语",
  ];
  mockGetResources.mockResolvedValue(
    titles.map((_, i) => ({ key: `s${i}`, name: `源${i}`, api: `http://s${i}` })),
  );
  mockSearchVideo.mockImplementation((_q: string, key: string) => {
    const index = parseInt(key.replace("s", ""), 10);
    return Promise.resolve({
      results: [{ id: `id-${index}`, title: titles[index], poster: "", year: "2019" }],
    });
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  clearSearchCaches();
});

describe("搜索端到端", () => {
  it("12 个源返回同一部片，界面上只出 1 张卡（角标 12 源）", async () => {
    twelveSourcesOfSameShow();
    const result = await searchAllSources("庆余年");

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].sourceCount).toBe(12);
    // 12 条原始记录都保留着，用户可以换源播放
    expect(result.groups[0].items).toHaveLength(12);
  });

  it("卡片标题是干净片名，不带源站噪声", async () => {
    twelveSourcesOfSameShow();
    const result = await searchAllSources("庆余年");
    expect(result.groups[0].title).toBe("庆余年");
  });

  it("精确匹配的片排在模糊匹配之前", async () => {
    mockGetResources.mockResolvedValue([
      { key: "a", name: "源A", api: "http://a" },
      { key: "b", name: "源B", api: "http://b" },
    ]);
    mockSearchVideo.mockImplementation((_q: string, key: string) =>
      Promise.resolve({
        results:
          key === "a"
            ? [{ id: "1", title: "繁花似锦", poster: "", year: "2020" }]
            : [{ id: "2", title: "繁花", poster: "", year: "2023" }],
      }),
    );

    const result = await searchAllSources("繁花");
    expect(result.groups.map((g) => g.title)).toEqual(["繁花", "繁花似锦"]);
  });

  it("一个慢源超时，其余源结果照常返回", async () => {
    mockGetResources.mockResolvedValue([
      { key: "fast", name: "快源", api: "http://fast" },
      { key: "slow", name: "慢源", api: "http://slow" },
    ]);
    mockSearchVideo.mockImplementation((_q: string, key: string) => {
      if (key === "slow") {
        // 永不 resolve，靠超时兜底
        return new Promise(() => {});
      }
      return Promise.resolve({
        results: [{ id: "1", title: "繁花", poster: "", year: "2023" }],
      });
    });

    const result = await searchAllSources("繁花", { timeoutMs: 60 });
    expect(result.groups).toHaveLength(1);
    expect(result.sources.find((s) => s.key === "slow")?.status).toBe("timeout");
    expect(result.sources.find((s) => s.key === "fast")?.status).toBe("ok");
  }, 10000);

  it("同名不同年份的片各出一张卡", async () => {
    mockGetResources.mockResolvedValue([
      { key: "a", name: "源A", api: "http://a" },
      { key: "b", name: "源B", api: "http://b" },
    ]);
    mockSearchVideo.mockImplementation((_q: string, key: string) =>
      Promise.resolve({
        results: [
          {
            id: key,
            title: "流浪地球",
            poster: "",
            year: key === "a" ? "2019" : "2027",
          },
        ],
      }),
    );

    const result = await searchAllSources("流浪地球");
    expect(result.groups).toHaveLength(2);
  });

  it("搜不到时返回 empty 状态而不是抛错", async () => {
    mockGetResources.mockResolvedValue([{ key: "a", name: "源A", api: "http://a" }]);
    mockSearchVideo.mockResolvedValue({ results: [] });

    const result = await searchAllSources("一个不存在的片名");
    expect(result.groups).toEqual([]);
    expect(result.sources[0].status).toBe("empty");
  });
});
