/**
 * 按剧合并测试。
 *
 * 这里的每一条用例都对应一个真实的坏结果：
 *  - 合并失效  → 用户看到十几张重复海报（旧版的核心问题）
 *  - 合并过度  → 点进去进了错的那部片（比重复更糟）
 *  - 顺序错乱  → 精确匹配的片被挤到后面
 */
import { groupResults, groupKeyOf, mergeIntoGroups, summarizeGroups } from "../group";
import type { SearchResult } from "@/services/api";

const make = (over: Partial<SearchResult>): SearchResult =>
  ({
    id: 1,
    title: "庆余年",
    poster: "",
    source: "src-a",
    source_name: "源A",
    year: "2019",
    ...over,
  }) as SearchResult;

describe("groupKeyOf", () => {
  it("同片不同源（写法完全一致）的键相同", () => {
    const a = make({ source: "a", title: "庆余年 第二季" });
    const b = make({ source: "b", title: "庆余年（第二季）" });
    expect(groupKeyOf(a)).toBe(groupKeyOf(b));
  });

  it("同一组内不同源的条目会被合并（这才是合并的真正入口）", () => {
    const items = [
      make({ source: "a", title: "庆余年 第二季", id: 1 }),
      make({ source: "b", title: "庆余年（第二季）", id: 2 }),
    ];
    expect(groupResults(items, "庆余年")).toHaveLength(1);
  });

  it("年份不同的同名片键不同", () => {
    expect(groupKeyOf(make({ title: "流浪地球", year: "2019" }))).not.toBe(
      groupKeyOf(make({ title: "流浪地球", year: "2027" })),
    );
  });
});

describe("groupResults · 合并", () => {
  it("十二个源的同名片合并成一组", () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      make({ source: `src-${i}`, source_name: `源${i}`, id: i }),
    );
    const groups = groupResults(items, "庆余年");
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(12);
    expect(groups[0].sourceCount).toBe(12);
  });

  it("同源重复 id 只保留一条", () => {
    const items = [
      make({ source: "a", id: 1 }),
      make({ source: "a", id: 1 }),
      make({ source: "b", id: 2 }),
    ];
    const groups = groupResults(items, "庆余年");
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(2);
    expect(groups[0].sourceCount).toBe(2);
  });

  it("缺年份的条目并入有年份的组", () => {
    const items = [
      make({ source: "a", year: "2019" }),
      make({ source: "b", year: "" }),
    ];
    const groups = groupResults(items, "庆余年");
    expect(groups).toHaveLength(1);
    expect(groups[0].year).toBe("2019");
  });

  it("年份明确不同则拆成两组", () => {
    const items = [
      make({ title: "流浪地球", year: "2019", source: "a" }),
      make({ title: "流浪地球", year: "2027", source: "b" }),
    ];
    const groups = groupResults(items, "流浪地球");
    expect(groups).toHaveLength(2);
  });

  it("不同片绝不合并（宁多不错）", () => {
    const items = [
      make({ title: "流浪地球", year: "2019" }),
      make({ title: "流浪地球2", year: "2023" }),
    ];
    const groups = groupResults(items, "流浪地球");
    expect(groups).toHaveLength(2);
  });

  it("空数组与脏数据不抛错", () => {
    expect(groupResults([], "x")).toEqual([]);
    expect(groupResults([null as unknown as SearchResult], "x")).toEqual([]);
    expect(groupResults([make({ title: "" })], "x")).toEqual([]);
  });
});

describe("groupResults · 排序", () => {
  it("精确匹配的片排在前面", () => {
    const items = [
      make({ title: "繁花似锦", year: "2020", source: "a" }),
      make({ title: "繁花", year: "2023", source: "b" }),
    ];
    const groups = groupResults(items, "繁花");
    expect(groups[0].title).toBe("繁花");
  });

  it("组内主条目取相关度最高的那条", () => {
    // 同一部片的两种写法（一个带版本噪声），应合并；主条目选更贴近关键词的那条
    const items = [
      make({ title: "庆余年 国语", source: "a", id: 1 }),
      make({ title: "庆余年", source: "b", id: 2 }),
    ];
    const groups = groupResults(items, "庆余年");
    expect(groups).toHaveLength(1);
    expect(groups[0].primary.title).toBe("庆余年");
    // 展示标题跟随主条目
    expect(groups[0].title).toBe("庆余年");
  });

  it("「番外」不会被并进正片（不同片绝不合并）", () => {
    const items = [
      make({ title: "庆余年", source: "a", id: 1 }),
      make({ title: "庆余年 番外", source: "b", id: 2 }),
    ];
    expect(groupResults(items, "庆余年")).toHaveLength(2);
  });

  it("展示标题保留原始写法（不被归一化污染）", () => {
    const items = [make({ title: "庆余年 第二季", source: "a" })];
    const groups = groupResults(items, "庆余年");
    expect(groups[0].title).toBe("庆余年 第二季");
    expect(groups[0].normalized).toBe("庆余年");
  });
});

describe("summarizeGroups", () => {
  it("统计部数 / 源数 / 条目数", () => {
    const items = [
      make({ title: "庆余年", source: "a", id: 1 }),
      make({ title: "庆余年", source: "b", id: 2 }),
      make({ title: "繁花", source: "a", id: 3, year: "2023" }),
    ];
    const groups = groupResults(items, "");
    const summary = summarizeGroups(groups);
    expect(summary.titles).toBe(2);
    expect(summary.sources).toBe(2); // a / b
    expect(summary.entries).toBe(3);
  });

  it("空结果返回全零", () => {
    expect(summarizeGroups([])).toEqual({ titles: 0, sources: 0, entries: 0 });
  });
});

describe("mergeIntoGroups", () => {
  it("重试补进来的新源并入已有组，角标增加", () => {
    const base = groupResults([make({ title: "繁花", source: "a", year: "2023" })], "繁花");
    expect(base[0].sourceCount).toBe(1);

    const merged = mergeIntoGroups(base, [make({ title: "繁花", source: "b", year: "2023", id: 9 })], "繁花");
    expect(merged).toHaveLength(1);
    expect(merged[0].sourceCount).toBe(2);
  });

  it("重试带来全新的片时新增一组", () => {
    const base = groupResults([make({ title: "繁花", source: "a", year: "2023" })], "");
    const merged = mergeIntoGroups(base, [make({ title: "琅琊榜", source: "b", year: "2015" })], "");
    expect(merged).toHaveLength(2);
  });

  it("空增量原样返回", () => {
    const base = groupResults([make({})], "");
    expect(mergeIntoGroups(base, [], "")).toBe(base);
  });
});
