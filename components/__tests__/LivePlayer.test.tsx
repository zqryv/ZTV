/**
 * LivePlayer 多线路自动切换与动态取流兜底测试（v2.8.1）。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import LivePlayer from "../LivePlayer";

jest.mock("expo-keep-awake", () => ({ useKeepAwake: () => {} }));
jest.mock("expo-av", () => {
  const ReactLocal = require("react");
  const { View } = require("react-native");
  const MockVideo = ReactLocal.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    ReactLocal.useImperativeHandle(ref, () => ({}), []);
    return ReactLocal.createElement(View, { testID: "live-video", ...props });
  });
  return { Video: MockVideo, ResizeMode: { CONTAIN: "contain" } };
});

describe("LivePlayer 多线路故障切换", () => {
  it("首选线路失败自动切到备用线路；静态全失败再调用官方动态取流", async () => {
    const urls = ["https://s1.example/live.m3u8", "https://s2.example/live.m3u8"];
    const resolveDynamicUrls = jest.fn(async () => ["https://dyn.example/fresh.m3u8"]);

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <LivePlayer
          streamUrl={urls[0]}
          candidateUrls={urls}
          resolveDynamicUrls={resolveDynamicUrls}
          onPlaybackStatusUpdate={() => {}}
        />,
      );
    });

    const videoUri = () =>
      tree.root.findByProps({ testID: "live-video" }).props.source.uri as string;

    expect(videoUri()).toBe(urls[0]);

    await act(async () => {
      tree.root.findByProps({ testID: "live-video" }).props.onError({});
    });
    expect(videoUri()).toBe(urls[1]);
    expect(resolveDynamicUrls).not.toHaveBeenCalled();

    // 第二条也失败 → 触发 pa:// 动态取流并追加新地址
    await act(async () => {
      tree.root.findByProps({ testID: "live-video" }).props.onError({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolveDynamicUrls).toHaveBeenCalledTimes(1);
    expect(videoUri()).toBe("https://dyn.example/fresh.m3u8");

    await act(async () => {
      tree.unmount();
    });
  });

  it("正常播放时左上角不渲染任何频道名或槽位文字浮层（含 3 秒后时段）", async () => {
    jest.useFakeTimers();
    try {
      const url = "https://only.example/live.m3u8";
      let tree!: renderer.ReactTestRenderer;
      await act(async () => {
        tree = renderer.create(
          <LivePlayer
            streamUrl={url}
            onPlaybackStatusUpdate={() => {}}
            {...({ channelTitle: "不应出现的频道名" } as Record<string, unknown>)}
          />,
        );
      });
      // 模拟起播成功，进入纯画面播放状态
      await act(async () => {
        tree.root.findByProps({ testID: "live-video" }).props.onPlaybackStatusUpdate({
          isLoaded: true,
          isPlaying: true,
          positionMillis: 1000,
        });
        jest.advanceTimersByTime(5000);
      });
      const { Text } = require("react-native");
      expect(tree.root.findAllByType(Text)).toHaveLength(0);
      expect(JSON.stringify(tree.toJSON())).not.toContain("不应出现的频道名");
      await act(async () => {
        tree.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("所有线路均失败时显示明确失败说明与「重新连接」按钮，点击后从头重试", async () => {
    const url = "https://only.example/live.m3u8";
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <LivePlayer streamUrl={url} onPlaybackStatusUpdate={() => {}} />,
      );
    });

    await act(async () => {
      tree.root.findByProps({ testID: "live-video" }).props.onError({});
    });
    expect(JSON.stringify(tree.toJSON())).toContain("当前频道暂时无法播放");

    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: "重新连接当前频道" }).props.onPress();
    });
    expect(tree.root.findByProps({ testID: "live-video" }).props.source.uri).toBe(url);

    await act(async () => {
      tree.unmount();
    });
  });
});
