/**
 * K歌搜索结果渲染回归测试（v2.8.1）：
 *  - 搜索发起即渲染预存曲库命中，避免在线链路慢 / 失败导致列表空白；
 *  - 在线结果到达后与本地命中合并去重并渲染；
 *  - 在线搜索超时后仍保留本地命中且退出搜索态；
 *  - 曲库热更新晚于搜索返回时不覆盖当前搜索结果。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokeScreen from "../karaoke/KaraokeScreen";
import { KaraokeTrack } from "@/constants/KaraokeConfig";

const mockCatalog: KaraokeTrack[] = [
  {
    id: "catalog-kw-999999-orig",
    source: "catalog",
    rid: "999999",
    title: "预存测试金曲",
    artist: "预存歌手",
    durationSec: 200,
    mvVid: "123456",
    hasMv: true,
    isAccompaniment: false,
    sourceLabel: "KTV曲库",
  },
];

const onlineTrack: KaraokeTrack = {
  id: "kuwo-888888",
  source: "kuwo",
  rid: "888888",
  title: "在线新歌 (伴奏)",
  artist: "在线歌手",
  durationSec: 210,
  hasMv: false,
  isAccompaniment: true,
  sourceLabel: "酷我伴奏",
};

let mockResolveCatalog: ((v: any) => void) | null = null;
let mockResolveSearch: ((v: any) => void) | null = null;
let mockCatalogDeferred = false;
const mockSearchFn = jest.fn();

jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({ useSafeTVEventHandler: () => {} }));
jest.mock("../karaoke/KaraokePlayer", () => () => null);
jest.mock("@/services/karaoke", () => {
  const actual = jest.requireActual("@/services/karaoke");
  return {
    ...actual,
    ensureKaraokeStateLoaded: async () => undefined,
    checkKaraokeSourceHealth: async () => ({ healthy: true, checkedAt: 1, label: "ok", failing: [] }),
    refreshKaraokeCatalog: async () =>
      mockCatalogDeferred
        ? new Promise((resolve) => { mockResolveCatalog = resolve; })
        : { tracks: mockCatalog, origin: "test", updatedAt: 1, fromCache: true },
    searchKaraokeTracks: (q: string, opts: any) => mockSearchFn(q, opts),
    getKaraokeSourceConfig: () => ({ customCatalogUrl: "", customApiBase: "", lastHealthSummary: null }),
    getKaraokeSourceStatus: () => ({ healthy: true, checkedAt: 0, label: "init", failing: [] }),
  };
});

function collectTexts(node: any): string[] {
  if (!node) return [];
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(collectTexts);
  if (node.children) return collectTexts(node.children);
  return [];
}

describe("K歌搜索结果渲染", () => {
  jest.setTimeout(20000);

  beforeEach(() => {
    mockSearchFn.mockReset();
    mockResolveCatalog = null;
    mockResolveSearch = null;
    mockCatalogDeferred = false;
  });

  it("搜索立即显示本地命中，在线结果到达后合并渲染", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockSearchFn.mockImplementation(
      () => new Promise((resolve) => { mockResolveSearch = resolve; }),
    );
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = renderer.create(<KaraokeScreen />); });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true)!;
      await act(async () => { input.props.onChangeText("预存测试金曲"); });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
      });

      // 在线未返回时，本地匹配已可见（不再空白）
      expect(collectTexts(tree!.toJSON()).join(" ")).toContain("已显示预存曲库");
      expect(tree!.root.findAllByProps({ testID: "karaoke-song-row-catalog-kw-999999-orig" }).length).toBeGreaterThan(0);

      await act(async () => {
        mockResolveSearch?.({ tracks: [onlineTrack], sources: ["酷我主曲库"], errors: [], catalog: mockCatalog });
        await new Promise((r) => setTimeout(r, 10));
      });
      const text = collectTexts(tree!.toJSON()).join(" ");
      expect(text).toContain("找到 2 首");
      expect(text).toContain("在线新歌 (伴奏)");
      expect(text).toContain("预存测试金曲");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });

  it("在线搜索超时后仍保留本地命中并结束搜索态", async () => {
    jest.useFakeTimers();
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockSearchFn.mockImplementation(() => new Promise(() => undefined));
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = renderer.create(<KaraokeScreen />); });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true)!;
      await act(async () => { input.props.onChangeText("预存测试金曲"); });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
      });
      expect(collectTexts(tree!.toJSON()).join(" ")).toContain("已显示预存曲库");

      await act(async () => {
        jest.advanceTimersByTime(6000);
      });
      const text = collectTexts(tree!.toJSON()).join(" ");
      expect(text).toContain("在线搜索失败");
      expect(text).toContain("预存测试金曲");
      const btnText = tree!.root
        .findAllByProps({ testID: "karaoke-search-button" })
        .map((n) => collectTexts(n).join(" "))
        .join(" ");
      expect(btnText).toContain("搜索");
      expect(btnText).not.toContain("搜索中");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("曲库热更新晚于搜索完成时不覆盖搜索结果", async () => {
    mockCatalogDeferred = true;
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockSearchFn.mockResolvedValue({
      tracks: [onlineTrack],
      sources: ["酷我主曲库"],
      errors: [],
      catalog: mockCatalog,
    });
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = renderer.create(<KaraokeScreen />); });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true)!;
      await act(async () => { input.props.onChangeText("在线新歌"); });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(collectTexts(tree!.toJSON()).join(" ")).toContain("在线新歌 (伴奏)");

      await act(async () => {
        mockResolveCatalog?.({ tracks: mockCatalog, origin: "late-catalog", updatedAt: 2, fromCache: false });
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(collectTexts(tree!.toJSON()).join(" ")).toContain("在线新歌 (伴奏)");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });
});
