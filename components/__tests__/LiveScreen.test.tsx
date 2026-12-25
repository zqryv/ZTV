/**
 * 电视 / ok台直播界面结构测试：
 * - 电视直播播放画面左上角不再出现「电视」「音乐台」或频道名浮层，且 LivePlayer 不再接收 channelTitle；
 * - 槽位 mtv（ok台）直接渲染卡拉OK界面。
 */
import React from "react";
import renderer from "react-test-renderer";
import LiveScreen from "../../app/live";

const mockLoadLiveSources = jest.fn(async () => undefined);
const mockLivePlayerProps: Record<string, unknown>[] = [];
let mockSlot: string = "tv";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => ({ slot: mockSlot }),
}));

jest.mock("@/components/LivePlayer", () => {
  const ReactLocal = require("react");
  const { View } = require("react-native");
  return (props: Record<string, unknown>) => {
    mockLivePlayerProps.push(props);
    return ReactLocal.createElement(View, { testID: "live-player", ...props });
  };
});

jest.mock("@/components/karaoke/KaraokeScreen", () => {
  const ReactLocal = require("react");
  const { View, Text } = require("react-native");
  return () =>
    ReactLocal.createElement(
      View,
      { testID: "karaoke-screen-entry" },
      ReactLocal.createElement(Text, null, "ok台 · 卡拉OK")
    );
});

jest.mock("@/services/m3u", () => ({
  fetchAndParseM3u: jest.fn(async () => [
    { id: "ch1", tvgId: "ch1", name: "CCTV-1 综合", group: "央视", url: "https://example.com/1.m3u8" },
    { id: "ch2", tvgId: "ch2", name: "CCTV-2 财经", group: "央视", url: "https://example.com/2.m3u8" },
  ]),
  getPlayableUrl: (u: string) => u,
}));

jest.mock("@/services/liveTv", () => ({
  fetchCntvLiveUrls: jest.fn(async () => []),
  findChannelSourceEntry: () => undefined,
  getStaticStreamCandidates: (ch: { url: string }) => [ch.url],
}));

jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    liveSources: [{ id: "preset-tv-cktv", name: "内置精选电视源", url: "builtin://tv-cktv" }],
    liveBindings: { tv: "preset-tv-cktv", mtv: null },
    loadLiveSources: mockLoadLiveSources,
  }),
}));

jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));

jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: () => {},
}));

jest.mock("@/components/navigation/ResponsiveNavigation", () => {
  const ReactLocal = require("react");
  return ({ children }: { children: unknown }) =>
    ReactLocal.createElement(ReactLocal.Fragment, null, children);
});

jest.mock("@/components/navigation/ResponsiveHeader", () => () => null);

function collectTexts(node: any): string[] {
  if (!node) return [];
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(collectTexts);
  if (node.children) return collectTexts(node.children);
  return [];
}

describe("LiveScreen 播放画面纯净与 ok台入口", () => {
  beforeEach(() => {
    mockSlot = "tv";
    mockLivePlayerProps.length = 0;
  });

  it("电视直播正常播放时不渲染「电视」「音乐台」或频道名文字，且 LivePlayer 不收到 channelTitle", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const tree = renderer.create(<LiveScreen />);
      await new Promise((resolve) => setTimeout(resolve, 60));

      const texts = collectTexts(tree.toJSON()).map((t) => t.trim()).filter(Boolean);
      expect(texts).toEqual([]);
      expect(tree.root.findByProps({ testID: "live-player" })).toBeTruthy();
      expect(mockLivePlayerProps.length).toBeGreaterThan(0);
      for (const p of mockLivePlayerProps) {
        expect("channelTitle" in p).toBe(false);
      }
      tree.unmount();
    } finally {
      spy.mockRestore();
    }
  }, 15000);

  it("mtv 槽位（ok台）渲染卡拉OK界面而不是 M3U 播放器", async () => {
    mockSlot = "mtv";
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const tree = renderer.create(<LiveScreen />);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(tree.root.findByProps({ testID: "karaoke-screen-entry" })).toBeTruthy();
      expect(tree.root.findAllByProps({ testID: "live-player" })).toHaveLength(0);
      tree.unmount();
    } finally {
      spy.mockRestore();
    }
  }, 15000);
});
