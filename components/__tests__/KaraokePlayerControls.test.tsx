/**
 * K歌播放器播放栏自动隐藏回归测试（v2.8.1）：
 *  - 起播后 6 秒自动隐藏底部播放栏，保持画面整洁；
 *  - 进度回调不会重置倒计时；
 *  - 遥控器按键 / 触摸 / 播放控制交互立即唤回播放栏并重启倒计时；
 *  - 暂停 / 加载 / 出错状态保持播放栏可见，不影响播放控制。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import KaraokePlayer from "../karaoke/KaraokePlayer";
import { KaraokeTrack } from "@/constants/KaraokeConfig";

const mockTrack: KaraokeTrack = {
  id: "kuwo-504612977",
  source: "kuwo",
  rid: "504612977",
  title: "稻香 (伴奏)",
  artist: "周杰伦",
  durationSec: 216,
  hasMv: true,
  isAccompaniment: false,
  sourceLabel: "酷我",
};

let mockVideoProps: Record<string, any> = {};
const mockTVHandlers: ((e: any) => void)[] = [];

jest.mock("expo-av", () => {
  const ReactLocal = require("react");
  const { View } = require("react-native");
  const MockVideo = ReactLocal.forwardRef((props: Record<string, any>, ref: unknown) => {
    ReactLocal.useImperativeHandle(ref, () => ({
      unloadAsync: jest.fn(async () => undefined),
      pauseAsync: jest.fn(async () => undefined),
      playAsync: jest.fn(async () => undefined),
      setPositionAsync: jest.fn(async () => undefined),
    }), []);
    mockVideoProps = props;
    return ReactLocal.createElement(View, { testID: "mock-karaoke-video", ...props });
  });
  return {
    Video: MockVideo,
    ResizeMode: { CONTAIN: "contain" },
    Audio: {
      setAudioModeAsync: jest.fn(async () => undefined),
      Sound: { createAsync: jest.fn(async () => ({ sound: {} })) },
    },
  };
});
jest.mock("expo-keep-awake", () => ({ useKeepAwake: () => {} }));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: (handler: (e: any) => void) => {
    mockTVHandlers.push(handler);
  },
}));
jest.mock("@/services/karaoke", () => {
  const actual = jest.requireActual("@/services/karaoke");
  return {
    ...actual,
    fetchKaraokeLyrics: async () => ({ lines: [] }),
    resolveKaraokePlayable: async (track: KaraokeTrack) => ({
      kind: "video",
      urls: ["https://video.example/mv.mp4"],
      headers: undefined,
      track,
      mode: "mv",
    }),
    findAccompanimentForTrack: async (track: KaraokeTrack) => track,
  };
});

const makeTree = () => renderer.create(
  <KaraokePlayer
    track={mockTrack}
    initialMode="mv"
    sessionKey={1}
    queue={[mockTrack]}
    onClose={jest.fn()}
    onPlayNextTrack={jest.fn()}
  />
);

const hasBar = (tree: renderer.ReactTestRenderer): boolean =>
  tree.root.findAllByProps({ testID: "karaoke-control-bar" }).length > 0;

describe("K歌播放器播放栏 6 秒自动隐藏", () => {
  jest.setTimeout(20000);

  beforeEach(() => {
    jest.useFakeTimers();
    mockVideoProps = {};
    mockTVHandlers.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("起播 6 秒后隐藏；进度回调不重置倒计时；遥控按键唤回并重启", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = makeTree(); });
      await act(async () => { await Promise.resolve(); });
      expect(hasBar(tree!)).toBe(true);

      await act(async () => { mockVideoProps.onReadyForDisplay(); });
      expect(hasBar(tree!)).toBe(true);

      await act(async () => { jest.advanceTimersByTime(5999); });
      expect(hasBar(tree!)).toBe(true);
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(hasBar(tree!)).toBe(false);

      // 播放进度回调不应把已隐藏的播放栏唤回或重启倒计时
      await act(async () => {
        mockVideoProps.onPlaybackStatusUpdate({ isLoaded: true, isPlaying: true, positionMillis: 1500 });
      });
      expect(hasBar(tree!)).toBe(false);

      // 遥控器任意按键唤回播放栏，6 秒后再次隐藏
      await act(async () => {
        mockTVHandlers.forEach((h) => h({ eventType: "down", eventKeyAction: 0 }));
      });
      expect(hasBar(tree!)).toBe(true);
      await act(async () => { jest.advanceTimersByTime(6000); });
      expect(hasBar(tree!)).toBe(false);

      // 触摸屏幕唤回播放栏
      await act(async () => {
        tree!.root.findByProps({ testID: "karaoke-player" }).props.onTouchStart();
      });
      expect(hasBar(tree!)).toBe(true);
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });

  it("暂停时保持播放栏可见，不影响播放/返回等控制", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => { tree = makeTree(); });
      await act(async () => { await Promise.resolve(); });
      await act(async () => { mockVideoProps.onReadyForDisplay(); });

      await act(async () => {
        mockVideoProps.onPlaybackStatusUpdate({ isLoaded: true, isPlaying: false, positionMillis: 3000 });
      });
      await act(async () => { jest.advanceTimersByTime(10000); });
      expect(hasBar(tree!)).toBe(true);
      expect(tree!.root.findAllByProps({ testID: "karaoke-toggle-play" }).length).toBeGreaterThan(0);
      expect(tree!.root.findAllByProps({ testID: "karaoke-close-player" }).length).toBeGreaterThan(0);
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      spy.mockRestore();
    }
  });
});
