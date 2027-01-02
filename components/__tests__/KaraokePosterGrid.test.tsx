/**
 * K歌搜索结果「海报网格」呈现回归测试（v2.8.1）：
 *  - 大屏/电视按多列海报卡片渲染，卡片带封面图或占位海报、序号、时长与伴奏/MV 角标；
 *  - 手机单列横向卡片仍保留完整详情与直达按钮；
 *  - 详情面板、搜索汇总与无障碍信息保持不变。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokeScreen, { describeKaraokeTrack } from "../karaoke/KaraokeScreen";
import { KaraokeTrack } from "@/constants/KaraokeConfig";

const coverTrack: KaraokeTrack = {
  id: "kuwo-504612977",
  source: "kuwo",
  rid: "504612977",
  title: "稻香 (伴奏)",
  artist: "周杰伦",
  album: "魔杰座",
  durationSec: 223,
  cover: "https://img1.kuwo.cn/wmvpic/324/s4s90/99/2794876793.jpg",
  hasMv: true,
  isAccompaniment: true,
  sourceLabel: "酷我伴奏",
};

const plainTrack: KaraokeTrack = {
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
  tracks: [coverTrack, plainTrack],
  sources: ["酷我主曲库"],
  errors: [],
  catalog: [],
}));

let mockLayout: any = {
  deviceType: "tv",
  spacing: 20,
  screenWidth: 1920,
  screenHeight: 1080,
  columns: 7,
  cardWidth: 251,
  cardHeight: 376,
  isPortrait: false,
  isSetTopBox: false,
  isLegacyTv: false,
  isHarmonyOS: false,
};

jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({ useSafeTVEventHandler: () => {} }));
jest.mock("../karaoke/KaraokePlayer", () => () => null);
jest.mock("@/hooks/useResponsiveLayout", () => {
  const actual = jest.requireActual("@/hooks/useResponsiveLayout");
  return { ...actual, useResponsiveLayout: () => mockLayout };
});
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

async function renderSearched() {
  let tree: renderer.ReactTestRenderer | null = null;
  await act(async () => { tree = renderer.create(<KaraokeScreen />); });
  const input = tree!.root
    .findAllByProps({ testID: "karaoke-search-input" })
    .find((n) => n.props.editable === true)!;
  await act(async () => { input.props.onChangeText("稻香"); });
  await act(async () => {
    tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
    await new Promise((r) => setTimeout(r, 20));
  });
  return tree!;
}

describe("K歌搜索结果海报网格", () => {
  jest.setTimeout(90000);

  beforeEach(() => {
    mockSearchFn.mockClear();
    mockLayout = {
      deviceType: "tv",
      spacing: 20,
      screenWidth: 1920,
      screenHeight: 1080,
      columns: 7,
      cardWidth: 251,
      cardHeight: 376,
      isPortrait: false,
      isSetTopBox: false,
      isLegacyTv: false,
      isHarmonyOS: false,
    };
  });

  it("电视端以三列海报卡片渲染，带封面图/占位海报/序号/时长与直达按钮", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      const mounted = await renderSearched();
      tree = mounted;

      const list = mounted.root.findAll((n) => typeof n.props?.numColumns === "number")[0];
      expect(list.props.numColumns).toBe(3);

      // 有封面的曲目渲染真实海报图
      const images = mounted.root.findAll((n) => typeof n.props?.source?.uri === "string");
      expect(images.some((n) => n.props.source.uri === coverTrack.cover)).toBe(true);

      // 无封面曲目使用占位海报（歌名首字）
      const plainRow = mounted.root.findByProps({ testID: `karaoke-song-row-${plainTrack.id}` });
      const plainText = collectTexts(plainRow).join(" ").replace(/\s+/g, "");
      expect(plainText).toContain("晴");
      expect(plainText).toContain("歌手：周杰伦");
      expect(plainText).toContain("时长：4:29");
      expect(plainText).toContain("专辑：叶惠美");

      // 序号与时长角标
      const coverRow = mounted.root.findByProps({ testID: `karaoke-song-row-${coverTrack.id}` });
      const coverText = collectTexts(coverRow).join(" ").replace(/\s+/g, "");
      expect(coverText).toContain("1");
      expect(coverText).toContain("3:43");
      expect(coverRow.props.accessibilityHint).toBe(describeKaraokeTrack(coverTrack));

      // 直达按钮与详情面板保持不变
      expect(mounted.root.findAllByProps({ testID: `karaoke-play-acc-${coverTrack.id}` }).length).toBeGreaterThan(0);
      expect(mounted.root.findAllByProps({ testID: `karaoke-play-mv-${coverTrack.id}` }).length).toBeGreaterThan(0);
      const detail = mounted.root.findByProps({ testID: "karaoke-focused-detail" });
      expect(collectTexts(detail).join(" ").replace(/\s+/g, "")).toContain(
        describeKaraokeTrack(coverTrack).replace(/\s+/g, ""),
      );
    } finally {
      const mounted = tree;
      if (mounted) await act(async () => { mounted.unmount(); });
      spy.mockRestore();
    }
  });

  it("手机端单列横向卡片仍展示完整详情与海报", async () => {
    mockLayout = {
      deviceType: "mobile",
      spacing: 8,
      screenWidth: 390,
      screenHeight: 844,
      columns: 3,
      cardWidth: 120,
      cardHeight: 168,
      isPortrait: true,
      isSetTopBox: false,
      isLegacyTv: false,
      isHarmonyOS: false,
    };
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      const mounted = await renderSearched();
      tree = mounted;
      const list = mounted.root.findAll((n) => typeof n.props?.numColumns === "number")[0];
      expect(list.props.numColumns).toBe(1);

      const row = mounted.root.findByProps({ testID: `karaoke-song-row-${coverTrack.id}` });
      const text = collectTexts(row).join(" ").replace(/\s+/g, "");
      expect(text).toContain("稻香(伴奏)");
      expect(text).toContain("来源：酷我伴奏");
      expect(text).toContain("支持原唱MV");
      expect(mounted.root.findAllByProps({ testID: `karaoke-play-mv-${plainTrack.id}` }).length).toBeGreaterThan(0);
    } finally {
      const mounted = tree;
      if (mounted) await act(async () => { mounted.unmount(); });
      spy.mockRestore();
    }
  });
});
