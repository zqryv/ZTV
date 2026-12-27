/**
 * K歌 KTV 点歌主界面测试：品牌展示（ok台已更名 K歌）、模式切换、歌曲行直达播放与源维护按钮。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokeScreen from "../karaoke/KaraokeScreen";
import { buildBuiltinKaraokeTracks } from "@/constants/KaraokeConfig";

const mockSearchFn = jest.fn(async (...args: any[]) => ({
  tracks: buildBuiltinKaraokeTracks(false),
  sources: ["酷我主曲库"],
  errors: [],
  catalog: [],
  receivedArgs: args,
}));
const mockHealthFn = jest.fn(async (...args: any[]) => ({
  healthy: true,
  searchOk: true,
  audioOk: true,
  mvOk: true,
  catalogOk: true,
  checkedAt: Date.now(),
  label: "曲源正常",
  failing: [],
}));
const mockRefreshCatalogFn = jest.fn(async (...args: any[]) => ({
  tracks: buildBuiltinKaraokeTracks(false),
  origin: "builtin-snapshot",
  updatedAt: Date.now(),
  fromCache: true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: () => {},
}));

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
    checkKaraokeSourceHealth: (opts: any) => mockHealthFn(opts),
    refreshKaraokeCatalog: (opts: any) => mockRefreshCatalogFn(opts),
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

function collectTexts(node: any): string[] {
  if (!node) return [];
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(collectTexts);
  if (node.children) return collectTexts(node.children);
  return [];
}

describe("KaraokeScreen K歌KTV点歌界面", () => {
  jest.setTimeout(20000);
  beforeEach(() => {
    mockSearchFn.mockClear();
    mockHealthFn.mockClear();
  });

  it("显示 K歌 · KTV点歌 标题与伴奏/MV 切换，点击歌曲行直达播放器", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<KaraokeScreen />);
      });
      const texts = collectTexts(tree!.toJSON()).join(" ");
      expect(texts).toContain("K歌 · KTV点歌");
      expect(texts).toContain("2.8.1");
      expect(texts).not.toContain("音乐台");
      expect(texts).not.toContain("ok台");
      expect(tree!.root.findByProps({ testID: "karaoke-tab-mv" })).toBeTruthy();
      expect(tree!.root.findByProps({ testID: "karaoke-maintain-button" })).toBeTruthy();

      // 点击第一行的 MV 直达按钮
      const firstTrack = buildBuiltinKaraokeTracks(true)[0];
      await act(async () => {
        tree!.root.findByProps({ testID: `karaoke-play-mv-${firstTrack.id}` }).props.onPress();
      });
      const playerMatches = tree!.root
        .findAllByProps({ testID: "mock-karaoke-player" })
        .filter((n) => typeof n.type === "string");
      expect(playerMatches.length).toBeGreaterThan(0);
      const player = playerMatches[0];
      expect(player.props.track.id).toBe(firstTrack.id);
      expect(player.props.initialMode).toBe("mv");
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });

  it("点击热门关键词调用 K歌搜索服务", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<KaraokeScreen />);
      });
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-hot-后来" }).props.onPress();
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(mockSearchFn).toHaveBeenCalledWith("后来", expect.objectContaining({ prefer: "accompaniment" }));
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });
});
