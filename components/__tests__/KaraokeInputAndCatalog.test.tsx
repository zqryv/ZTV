/**
 * K歌界面输入与预存曲库交互回归测试（v2.8.1）。
 *
 * 覆盖：
 *  - 搜索框 onChangeText 直连且不被 Pressable 父容器抢焦点，有「唤出键盘」直达入口；
 *  - 预存曲库（catalog.json）与内置种子合并展示、去重、按伴奏/MV 模式排序；
 *  - 搜索无结果时回退本地预存曲库匹配，不再清空列表；
 *  - 点击歌曲行可选中并拉起播放器。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokeScreen, { buildKaraokeDefaultTracks } from "../karaoke/KaraokeScreen";
import { buildBuiltinKaraokeTracks, KaraokeTrack } from "@/constants/KaraokeConfig";

const mockCatalog: KaraokeTrack[] = [
  {
    id: "catalog-kw-acc-504612977-acc",
    source: "catalog",
    rid: "504612977",
    title: "稻香 (伴奏)",
    artist: "周杰伦",
    durationSec: 223,
    hasMv: false,
    isAccompaniment: true,
    sourceLabel: "KTV曲库",
  },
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

const mockSearchFn = jest.fn(async (...args: any[]) => ({
  tracks: [],
  sources: [],
  errors: ["在线搜索不可用"],
  catalog: mockCatalog,
  receivedArgs: args,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({ useSafeTVEventHandler: () => {} }));
jest.mock("../karaoke/KaraokePlayer", () => {
  const ReactLocal = require("react");
  const { View, Text } = require("react-native");
  return (props: Record<string, unknown>) =>
    ReactLocal.createElement(
      View,
      { testID: "mock-karaoke-player", ...props },
      ReactLocal.createElement(Text, null, "player")
    );
});

jest.mock("@/services/karaoke", () => {
  const actual = jest.requireActual("@/services/karaoke");
  return {
    ...actual,
    ensureKaraokeStateLoaded: async () => undefined,
    checkKaraokeSourceHealth: async () => ({
      healthy: true,
      searchOk: true,
      audioOk: true,
      mvOk: true,
      catalogOk: true,
      checkedAt: Date.now(),
      label: "曲源正常",
      failing: [],
    }),
    refreshKaraokeCatalog: async () => ({
      tracks: mockCatalog,
      origin: "test-catalog",
      updatedAt: Date.now(),
      fromCache: true,
    }),
    searchKaraokeTracks: (q: string, opts: any) => mockSearchFn(q, opts),
    getKaraokeSourceConfig: () => ({
      customCatalogUrl: "",
      customApiBase: "",
      preferredCatalogUrl: "",
      lastHealthSummary: null,
      lastHealthCheck: 0,
      lastCatalogRefresh: 0,
    }),
    getKaraokeSourceStatus: () => ({
      healthy: true,
      searchOk: true,
      audioOk: true,
      mvOk: true,
      catalogOk: true,
      checkedAt: 0,
      label: "源检测中",
      failing: [],
    }),
  };
});

function collectJsonTexts(node: any): string[] {
  if (!node) return [];
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(collectJsonTexts);
  if (node.children) return collectJsonTexts(node.children);
  return [];
}

describe("K歌输入与预存歌曲交互", () => {
  beforeEach(() => {
    mockSearchFn.mockClear();
  });

  it("合并预存曲库与内置种子，去重并按模式排序", () => {
    const acc = buildKaraokeDefaultTracks(mockCatalog, "accompaniment");
    expect(acc.length).toBeGreaterThanOrEqual(buildBuiltinKaraokeTracks(true).length);
    expect(acc.filter((t) => t.title === "稻香 (伴奏)").length).toBe(1);
    expect(acc.some((t) => t.title === "预存测试金曲")).toBe(true);
    expect(acc[0].isAccompaniment).toBe(true);

    const mv = buildKaraokeDefaultTracks(mockCatalog, "mv");
    expect(mv[0].hasMv).toBe(true);
    expect(mv.some((t) => t.title === "预存测试金曲")).toBe(true);
  });

  it("搜索框可输入字符、无 Pressable 父容器抢焦点，且提供唤出键盘按钮", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<KaraokeScreen />);
      });
      const input = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true);
      expect(input).toBeTruthy();
      expect(input!.props.showSoftInputOnFocus).toBe(true);
      expect(typeof input!.props.onChangeText).toBe("function");

      // TextInput 的直接父节点不得是 Pressable（TV 焦点回弹会导致无法输入）
      expect(input!.parent?.type).not.toBe("Pressable");

      await act(async () => {
        input!.props.onChangeText("稻香");
      });
      const updated = tree!.root
        .findAllByProps({ testID: "karaoke-search-input" })
        .find((n) => n.props.editable === true);
      expect(updated!.props.value).toBe("稻香");

      const keyboardBtn = tree!.root.findByProps({
        testID: "karaoke-search-input-keyboard-button",
      });
      expect(typeof keyboardBtn.props.onPress).toBe("function");
      await act(async () => {
        keyboardBtn.props.onPress();
      });
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  }, 20000);

  it("预存歌曲正常渲染，点击歌曲行进入播放器", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<KaraokeScreen />);
      });
      const texts = collectJsonTexts(tree!.toJSON()).join(" ");
      expect(texts).toContain("预存测试金曲");
      expect(texts).toContain("稻香 (伴奏)");

      const row = tree!.root.findByProps({
        testID: "karaoke-song-row-catalog-kw-999999-orig",
      });
      await act(async () => {
        row.props.onPress();
      });
      const player = tree!.root.findAllByProps({ testID: "mock-karaoke-player" })
        .filter((n) => typeof n.type === "string")[0];
      expect(player).toBeTruthy();
      expect(player.props.track.title).toBe("预存测试金曲");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });

  it("在线搜索无结果时回退本地预存曲库匹配，不清空列表", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<KaraokeScreen />);
      });
      await act(async () => {
        const input = tree!.root
          .findAllByProps({ testID: "karaoke-search-input" })
          .find((n) => n.props.editable === true);
        input!.props.onChangeText("预存测试金曲");
      });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-search-button" }).props.onPress();
        await new Promise((r) => setTimeout(r, 20));
      });
      const texts = collectJsonTexts(tree!.toJSON()).join(" ");
      expect(texts).toContain("已从预存曲库匹配");
      expect(texts).toContain("预存测试金曲");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });
});
