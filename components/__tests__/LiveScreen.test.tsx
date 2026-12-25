/**
 * 电视 / 音乐台直播界面结构测试：
 * 播放画面左上角不再出现常驻「电视」「音乐台」入口胶囊或源名称。
 */
import React from "react";
import renderer from "react-test-renderer";
import LiveScreen from "../../app/live";

const mockLoadLiveSources = jest.fn(async () => undefined);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => ({ slot: "tv" }),
}));

jest.mock("@/components/LivePlayer", () => {
  const ReactLocal = require("react");
  const { View } = require("react-native");
  return (props: Record<string, unknown>) =>
    ReactLocal.createElement(View, { testID: "live-player", ...props });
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

describe("LiveScreen 播放画面整洁性（电视 / 音乐台入口一致）", () => {
  it("正常播放时左上角不渲染「电视」「音乐台」胶囊与源名称", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const tree = renderer.create(<LiveScreen />);
      // 等待异步频道加载 promise 完成
      await new Promise((resolve) => setTimeout(resolve, 50));

      const texts = collectTexts(tree.toJSON()).map((t) => t.trim()).filter(Boolean);
      expect(texts).not.toContain("电视");
      expect(texts).not.toContain("音乐台");
      expect(texts.some((t) => t.includes("内置精选电视源"))).toBe(false);
      expect(tree.root.findByProps({ testID: "live-player" })).toBeTruthy();
      tree.unmount();
    } finally {
      spy.mockRestore();
    }
  }, 15000);
});
