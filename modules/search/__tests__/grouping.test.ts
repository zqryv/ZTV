/**
 * 搜索结果的「按剧合并」层（v2.8.1 搜索重写的核心）。
 *
 * 这一层解决的问题很具体：多源聚合搜索后，同一部剧会在十几个源里各出现一次，
 * 用户看到一整屏重复海报，真正想要的那部被挤到第二屏之外。
 * 合并规则只要有一条写错，界面就会「该合的没合、不该合的乱合」——
 * 所以下面把每条规则单独钉住。
 */
import {
  groupResults,
  summarizeGroups,
  normalizeForGrouping,
  groupKey,
  relevance,
  type TitleGroup,
} from "../grouping";
import type { SearchResult } from "@/services/api";

/** 造一条最小可用的搜索结果 */
function item(partial: Partial<SearchResult> & { title: string }): SearchResult {
  return {
    id: partial.id ?? 1,
    title: partial.title,
    poster: partial.poster ?? "",
    episodes: partial.episodes ?? [],
    source: partial.source ?? "src-a",
    source_name: partial.source_name ?? "源A",
    class: partial.class,
    type_name: partial.type_name,
    year: partial.year ?? "",
    desc: partial.desc,
  };
}

describe("normalizeForGrouping", () => {
  it("清掉语言 / 画质 / 字幕等噪声后缀", () => {
    expect(normalizeForGrouping("庆余年（国语）")).toBe("庆余年");
    expect(normalizeForGrouping("繁花[高清]")).toBe("繁花");
    expect(normalizeForGrouping("三体（中字）")).toBe("三体");
  });

  it("清掉季数标记，让不同季的写法落到同一基名", () => {
    expect(normalizeForGrouping("漫长的季节 Season 1")).toBe("漫长的季节");
    expect(normalizeForGrouping("漫长的季节 第1季")).toBe("漫长的季节");
  });

  it("清掉年份、标点与空白后仍然可比", () => {
    expect(normalizeForGrouping("流浪地球 2 (2023)")).toBe("流浪地球2");
    expect(normalizeForGrouping("流浪地球2")).toBe("流浪地球2");
    expect(normalizeForGrouping("The  Last  of Us")).toBe("thelastofus");
  });

  it("空值不抛错", () => {
    expect(normalizeForGrouping("")).toBe("");
    expect(normalizeForGrouping(undefined as unknown as string)).toBe("");
  });
});

describe("groupKey", () => {
  it("同名同年得到同一个键", () => {
    expect(groupKey(item({ title: "繁花", year: "2023" }))).toBe(
      groupKey(item({ title: "繁花（国语）", year: "2023" })),
    );
  });

  it("同名不同年得到不同的键，避免把 1994 与 2019 的《倚天》混成一部", () => {
    expect(groupKey(item({ title: "倚天屠龙记", year: "1994" }))).not.toBe(
      groupKey(item({ title: "倚天屠龙记", year: "2019" })),
    );
  });

  it("缺年份时用占位符，不与有年份的键相同", () => {
    expect(groupKey(item({ title: "繁花" }))).not.toBe(groupKey(item({ title: "繁花", year: "2023" })));
    expect(groupKey(item({ title: "繁花" }))).toContain("|-");
  });
});

describe("groupResults", () => {
  it("同一部剧的多个源合并成一张卡，items 全部保留", () => {
    const groups = groupResults(
      [
        item({ title: "繁花", source: "a", source_name: "源A", year: "2023" }),
        item({ title: "繁花", source: "b", source_name: "源B", year: "2023" }),
        item({ title: "繁花（国语）", source: "c", source_name: "源C", year: "2023" }),
      ],
      "繁花",
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(3);
    expect(groups[0].sourceCount).toBe(3);
    expect(groups[0].title).toBe("繁花");
  });

  it("一部片只出现一次，不再刷屏", () => {
    const raw = Array.from({ length: 12 }, (_, i) =>
      item({ title: "庆余年", source: `s${i}`, source_name: `源${i}`, year: "2019" }),
    );
    const groups = groupResults(raw, "庆余年");
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(12);
    expect(groups[0].sourceCount).toBe(12);
  });

  it("一边缺年份时仍可合并（同一部剧不同源元数据完整度不同）", () => {
    const groups = groupResults(
      [
        item({ title: "三体", source: "a", year: "2023" }),
        item({ title: "三体", source: "b" }),
      ],
      "三体",
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].sourceCount).toBe(2);
  });

  it("不同剧不会被合并", () => {
    const groups = groupResults(
      [item({ title: "繁花" }), item({ title: "狂飙" }), item({ title: "三体" })],
      "剧",
    );
    expect(groups).toHaveLength(3);
  });

  it("跨年同名剧保持独立分组", () => {
    const groups = groupResults(
      [
        item({ title: "倚天屠龙记", year: "1994", source: "a" }),
        item({ title: "倚天屠龙记", year: "2019", source: "b" }),
      ],
      "倚天",
    );
    expect(groups).toHaveLength(2);
  });

  it("完全匹配关键词的结果排在最前", () => {
    const groups = groupResults(
      [item({ title: "繁花似锦" }), item({ title: "繁花" })],
      "繁花",
    );
    expect(groups[0].title).toBe("繁花");
  });

  it("源多的排在前（同一相关度下更可信）", () => {
    const groups = groupResults(
      [
        item({ title: "剧甲", source: "a" }),
        item({ title: "剧乙", source: "a" }),
        item({ title: "剧乙", source: "b" }),
      ],
      "",
    );
    expect(groups[0].title).toBe("剧乙");
  });

  it("primary 一定来自 items，详情页据此打开", () => {
    const groups = groupResults(
      [
        item({ title: "繁花", source: "a", poster: "" }),
        item({ title: "繁花", source: "b", poster: "http://x/p.jpg" }),
      ],
      "繁花",
    );
    expect(groups[0].items).toContain(groups[0].primary);
    // 有海报的那条更适合当主条目
    expect(groups[0].primary.poster).toBe("http://x/p.jpg");
    expect(groups[0].poster).toBe("http://x/p.jpg");
  });

  it("空输入返回空数组而不是 undefined", () => {
    expect(groupResults([], "任意")).toEqual([]);
  });

  it("标题缺失的脏数据不炸页面（落在无标题桶里）", () => {
    expect(() => groupResults([item({ title: "" })], "x")).not.toThrow();
  });

  it("不修改传入的原数组（增量渲染会反复调用）", () => {
    const raw = [item({ title: "繁花", source: "a" }), item({ title: "繁花", source: "b" })];
    const snapshot = raw.map((r) => r.source);
    groupResults(raw, "繁花");
    expect(raw.map((r) => r.source)).toEqual(snapshot);
    expect(raw).toHaveLength(2);
  });
});

describe("relevance", () => {
  it("完全相等最高", () => {
    expect(relevance(item({ title: "繁花" }), "繁花")).toBeGreaterThan(
      relevance(item({ title: "繁花似锦" }), "繁花"),
    );
  });

  it("前缀匹配高于中间匹配", () => {
    expect(relevance(item({ title: "繁花似锦" }), "繁花")).toBeGreaterThan(
      relevance(item({ title: "旧日繁花" }), "繁花"),
    );
  });

  it("不含关键词为 0", () => {
    expect(relevance(item({ title: "三体" }), "繁花")).toBe(0);
  });

  it("空关键词不产生噪声分数", () => {
    expect(relevance(item({ title: "繁花" }), "")).toBe(0);
  });
});

describe("summarizeGroups", () => {
  it("统计部数 / 条目数 / 源数", () => {
    const groups: TitleGroup[] = groupResults(
      [
        item({ title: "繁花", source: "a" }),
        item({ title: "繁花", source: "b" }),
        item({ title: "三体", source: "a" }),
      ],
      "剧",
    );
    const summary = summarizeGroups(groups);
    expect(summary.titles).toBe(2);
    expect(summary.entries).toBe(3);
    expect(summary.sources).toBe(2);
  });

  it("空结果全为 0，不出现 NaN", () => {
    expect(summarizeGroups([])).toEqual({ titles: 0, entries: 0, sources: 0 });
  });
});
