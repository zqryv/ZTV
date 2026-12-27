/**
 * 首页分类顺序与入口同轨展示回归防护（v2.8.1）。
 *
 * 依据 OrionTV 最新版首页结构：电视 / ok台 / 在线音乐 / 广播 不再是顶部独立大卡片，
 * 而是紧跟「豆瓣 Top250」之后的内容分类胶囊，与其余分类尺寸、焦点规则完全一致。
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import useHomeStore, { isEntryCategory } from "../homeStore";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

describe("首页分类与功能入口", () => {
  it("四个功能入口紧跟「豆瓣 Top250」之后，顺序一致", () => {
    const titles = useHomeStore.getState().categories.map((c) => c.title);
    const doubanIndex = titles.findIndex((title) => /豆瓣\s*Top250/i.test(title));
    expect(doubanIndex).toBeGreaterThanOrEqual(0);
    expect(titles.slice(doubanIndex + 1, doubanIndex + 5)).toEqual([
      "电视",
      "ok台",
      "在线音乐",
      "收音机",
    ]);
  });

  it("入口分类仍保留跳转语义，不参与点播内容加载", () => {
    const categories = useHomeStore.getState().categories;
    const entries = categories.filter((c) => isEntryCategory(c));
    expect(entries.map((c) => c.type)).toEqual(["live", "live", "music", "radio"]);
    expect(entries.map((c) => c.slot)).toEqual(["tv", "mtv", undefined, undefined]);
  });

  it("首页不再单独渲染入口大卡片，全部入口与其它分类同轨同尺寸", () => {
    const code = readFileSync(resolve(process.cwd(), "app/index.tsx"), "utf8");
    expect(code).not.toContain("quickEntries");
    expect(code).not.toContain("entryCard");
    expect(code).toContain("const contentCategories = categories;");
    expect(code).toContain('item.type === "radio" ? "广播" : item.title');
  });
});
