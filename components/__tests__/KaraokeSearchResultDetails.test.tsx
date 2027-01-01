/**
 * K歌搜索结果详情展示回归测试（v2.8.1）：
 *  - 搜索结果行完整展示歌名、歌手、时长、专辑、曲源、伴奏/MV 说明，不再单行截断；
 *  - 焦点徽标与标题分离，聚焦时不挤压歌名；
 *  - 搜索详情汇总不截断，电视端聚焦详情条展示当前曲目完整信息。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokeScreen, { describeKaraokeTrack } from "../karaoke/KaraokeScreen";
import { KaraokeTrack } from "@/constants/KaraokeConfig";

const detailedTrack: KaraokeTrack = {
  id: "kuwo-504612977",
  source: "kuwo",
  rid: "504612977",
  title: "稻香 (伴奏) 超长完整的KTV伴奏曲目标题用于验证不截断展示效果",
  artist: "周杰伦",
  album: "魔杰座",
  durationSec: 223,
  cover: "https://img1.kuwo.cn/star/albumcover/500/12/34.jpg",
  hasMv: true,
  isAccompaniment: true,
  sourceLabel: "酷我伴奏",
};

const secondTrack: KaraokeTrack = {
  id: "kuwo-777777",
  source: "kuwo",
  rid: "777777",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  durationSec: 269,
  hasMv: true,
  isAccompaniment: false,
  sourceLabel: "酷我",
};

const mockSearchFn = jest.fn(async (..._args: any[]) => ({
  tracks: [detailedTrack, secondTrack],
  sources: ["酷我主曲库"],
  errors: [],
  catalog: [],
}));

jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({ useSafeTVEventHandler: () => {} }));
jest.mock("../karaoke/KaraokePlayer", () => () => null);
jest.mock("@/services/karaoke", () => {
  const actual = jest.requireActual("@/services/karaoke");
  return {
    ...actual,
    ensureKaraokeStateLoaded: async () => undefined,
    checkKaraokeSourceHealth: async () => ({ healthy: true, checkedAt: 1, label: "曲源正常", failing: [] }),
    refreshKaraokeCatalog: async () => ({ tracks: [], origin: "test", updatedAt: 1, fromCache: true }),
    searchKaraokeTracks: (_q: string, _opts: any) => mockSearchFn(),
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

describe("K歌搜索结果详情完整展示", () => {
  jest.setTimeout(20000);

  beforeEach(() => {
    mockSearchFn.mockClear();
  });

  it("结果行展开歌名/歌手/时长/专辑/来源，标题允许两行且焦点徽标分离", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = renderer.create(<KaraokeScreen />); });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true)!;
      await act(async () => { input.props.onChangeText("稻香"); });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
        await new Promise((r) => setTimeout(r, 20));
      });

      const row = tree!.root.findByProps({ testID: `karaoke-song-row-${detailedTrack.id}` });
      const rowText = collectTexts(row).join(" ").replace(/\s+/g, "");
      expect(rowText).toContain(detailedTrack.title.replace(/\s+/g, ""));
      expect(rowText).toContain("歌手：周杰伦");
      expect(rowText).toContain("时长：3:43");
      expect(rowText).toContain("来源：酷我伴奏");
      expect(rowText).toContain("专辑：魔杰座");
      expect(rowText).toContain("支持原唱MV");
      expect(row.props.accessibilityHint).toContain("专辑：魔杰座");
      expect(row.props.accessibilityHint).toContain("时长：3:43");

      // 标题不再被限制为单行，且不再与其他徽标挤在同一行
      const title = tree!.root.findByProps({ testID: `karaoke-song-title-${detailedTrack.id}` });
      expect(title.props.numberOfLines).toBeGreaterThanOrEqual(2);
      expect(collectTexts(title).join("")).toBe(detailedTrack.title);

      // 搜索详情汇总与聚焦详情条均可见
      const summary = tree!.root.findByProps({ testID: "karaoke-result-summary" });
      const summaryText = collectTexts(summary).join(" ").replace(/\s+/g, "");
      expect(summaryText).toContain("搜索词：「稻香」");
      expect(summaryText).toMatch(/当前列表\d+首/);
      expect(summary.findAll((n) => typeof n.props?.numberOfLines === "number").length).toBeGreaterThan(0);
      expect(
        Math.max(...summary.findAll((n) => typeof n.props?.numberOfLines === "number")
          .map((n) => n.props.numberOfLines)),
      ).toBeGreaterThanOrEqual(2);

      const focusDetail = tree!.root.findByProps({ testID: "karaoke-focused-detail" });
      expect(collectTexts(focusDetail).join(" ").replace(/\s+/g, "")).toContain(
        describeKaraokeTrack(detailedTrack).replace(/\s+/g, ""),
      );
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });

  it("遥控器聚焦到另一首歌时详情条同步切换", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = renderer.create(<KaraokeScreen />); });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true)!;
      await act(async () => { input.props.onChangeText("稻香"); });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
        await new Promise((r) => setTimeout(r, 20));
      });

      await act(async () => {
        tree!.root.findByProps({ testID: `karaoke-song-row-${secondTrack.id}` }).props.onFocus();
      });
      const focusDetail = tree!.root.findByProps({ testID: "karaoke-focused-detail" });
      const detailText = collectTexts(focusDetail).join(" ").replace(/\s+/g, "");
      expect(detailText).toContain("专辑：叶惠美");
      expect(detailText).toContain("时长：4:29");
      expect(detailText).toContain("来源：酷我");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });
});
