/**
 * 标题归一化与相关度打分测试。
 *
 * 这组用例守的是「判断两条记录是不是同一部片」这条底线：
 * 归一化一旦漏掉某种噪声，合并就会失效（同片变多片）；
 * 归一化一旦过度（把有意义的差异吃掉），不同的片就会被合错。
 * 两个方向都要钉住。
 */
import { normalizeTitle, scoreResult } from "../normalize";
import type { SearchResult } from "@/services/api";

const make = (over: Partial<SearchResult> = {}): SearchResult =>
  ({
    id: "1",
    title: "庆余年",
    poster: "",
    source: "src",
    source_name: "源",
    year: "2019",
    ...over,
  }) as SearchResult;

describe("normalizeTitle", () => {
  it("去掉「第X季」标记", () => {
    expect(normalizeTitle("庆余年 第二季")).toBe("庆余年");
    expect(normalizeTitle("庆余年 第2季")).toBe("庆余年");
    expect(normalizeTitle("庆余年（第二季）")).toBe("庆余年");
  });

  /**
   * 裸数字后缀**不**剥离 —— 这是一个刻意的取舍。
   *
   * 「庆余年2」到底是「庆余年 第二季」还是另一部叫这个名字的片，
   * 光看字符串无法确定。若一律当季数剥掉，「流浪地球2」就会被并进
   * 「流浪地球」，用户点进去看错片 —— 这比多显示一张卡糟糕得多。
   * 因此这里选择保守：宁可分成两卡，也不错合并。
   */
  it("裸数字后缀保守保留（宁可多一卡，不合并错片）", () => {
    expect(normalizeTitle("庆余年2")).toBe("庆余年2");
    expect(normalizeTitle("流浪地球2")).not.toBe(normalizeTitle("流浪地球"));
  });

  it("去掉英文 season / s01 标记", () => {
    expect(normalizeTitle("The Last of Us S01")).toBe(normalizeTitle("The Last of Us"));
    expect(normalizeTitle("The Last of Us Season 2")).toBe(normalizeTitle("The Last of Us"));
  });

  it("去掉括号里的版本说明", () => {
    expect(normalizeTitle("繁花（国语）")).toBe(normalizeTitle("繁花"));
    expect(normalizeTitle("繁花【高清】")).toBe(normalizeTitle("繁花"));
    expect(normalizeTitle("流浪地球(中字)")).toBe(normalizeTitle("流浪地球"));
  });

  it("去掉不带括号的版本词", () => {
    expect(normalizeTitle("繁花 国语")).toBe(normalizeTitle("繁花"));
    expect(normalizeTitle("流浪地球2 高清")).toBe(normalizeTitle("流浪地球2"));
  });

  it("全角字母数字折算为半角", () => {
    expect(normalizeTitle("流浪地球２")).toBe(normalizeTitle("流浪地球2"));
    expect(normalizeTitle("ＴＨＥ　ＬＡＳＴ")).toBe(normalizeTitle("the last"));
  });

  it("去掉标点与分隔符", () => {
    expect(normalizeTitle("庆余年·第二季")).toBe("庆余年");
    expect(normalizeTitle("  繁花  ")).toBe("繁花");
    expect(normalizeTitle("繁花-2023")).toBe("繁花");
  });

  it("吃掉标题里的年份", () => {
    expect(normalizeTitle("流浪地球 2019")).toBe(normalizeTitle("流浪地球"));
  });

  it("保留有意义的差异，不做过度归一", () => {
    // 不同的片必须归一化后仍然不同，否则会被错误合并
    expect(normalizeTitle("流浪地球")).not.toBe(normalizeTitle("流浪地球2"));
    expect(normalizeTitle("三体")).not.toBe(normalizeTitle("三体前传"));
  });

  it("空输入返回空串，不抛错", () => {
    expect(normalizeTitle("")).toBe("");
    expect(normalizeTitle(undefined as unknown as string)).toBe("");
  });
});

describe("scoreResult", () => {
  const query = "繁花";

  it("完全匹配得最高分", () => {
    const exact = scoreResult(make({ title: "繁花" }), query);
    const prefix = scoreResult(make({ title: "繁花似锦" }), query);
    const unrelated = scoreResult(make({ title: "琅琊榜" }), query);
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(unrelated);
  });

  it("前缀匹配不劣于包含匹配", () => {
    // 「繁花」开头 vs 「繁花」在中段：前缀的定位性更强，不该更低
    const prefix = scoreResult(make({ title: "繁花似锦" }), query);
    const contains = scoreResult(make({ title: "又是繁花" }), query);
    expect(prefix).toBeGreaterThanOrEqual(contains);
  });

  it("完全匹配在 100 分档", () => {
    expect(scoreResult(make({ title: "繁花" }), query)).toBeGreaterThanOrEqual(100);
  });

  it("用户输入更细（带季数）时仍能命中主干", () => {
    // 搜「庆余年」应能命中「庆余年2」
    expect(scoreResult(make({ title: "庆余年2" }), "庆余年")).toBeGreaterThan(50);
  });

  it("毫无关系的标题得低分", () => {
    expect(scoreResult(make({ title: "琅琊榜" }), "繁花")).toBeLessThan(50);
  });

  it("同等相关度下，较新的年份略占优", () => {
    const older = scoreResult(make({ title: "繁花", year: "2005" }), query);
    const newer = scoreResult(make({ title: "繁花", year: "2023" }), query);
    expect(newer).toBeGreaterThan(older);
  });

  it("年份缺失不影响打分，不抛错", () => {
    expect(() => scoreResult(make({ title: "繁花", year: "" }), query)).not.toThrow();
  });

  it("空查询返回 0", () => {
    expect(scoreResult(make(), "")).toBe(0);
  });
});
