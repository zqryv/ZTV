/**
 * 视频缓存预取回归（v2.8.1）：
 * 1) 去广告关闭时仍预取下一集 m3u8（纯本地副本缓存）；
 * 2) TV 以太网 / Web unknown 网络不再被误判为蜂窝，允许后台缓存直链视频。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { useVideoCachePrefetch } from "../useVideoCachePrefetch";

const mockPrefetchFilteredPlaylist = jest.fn(async (..._args: any[]) => null);
const mockCacheVideo = jest.fn(async (..._args: any[]) => null);
const mockGetCachedVideoUri = jest.fn(async (..._args: any[]) => null);

jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: {
    fetch: jest.fn(async () => ({ isConnected: true, type: "unknown" })),
  },
}));
jest.mock("@/services/videoCache", () => ({
  buildVideoCacheKey: (...args: any[]) => `video|${args.join("|")}`,
  buildVideoPlaylistCacheKey: (...args: any[]) => `playlist|${args.join("|")}`,
  cacheVideo: (key: any, url: any, opts?: any) => mockCacheVideo(key, url, opts),
  getCachedVideoUri: (key: any) => mockGetCachedVideoUri(key),
  isVideoCacheableUrl: (url: string) => /\.(mp4|mkv)(\?|#|$)/i.test(url || ""),
  prefetchFilteredPlaylist: (url: any, key: any, opts?: any) =>
    mockPrefetchFilteredPlaylist(url, key, opts),
}));
jest.mock("@/stores/videoCacheStore", () => ({
  useVideoCacheStore: (selector: any) =>
    selector({ enabled: true, preloadNext: true, hydrated: true, hydrate: jest.fn() }),
}));
jest.mock("@/stores/adBlockStore", () => ({
  useAdBlockStore: (selector: any) => selector({ enabled: false }),
}));

const NEXT_M3U8 = "https://cdn.example.com/vod/ep2.m3u8";
const NEXT_MP4 = "https://cdn.example.com/vod/ep1.mp4";

const Harness = ({ episodes, currentEpisodeIndex }: any) => {
  useVideoCachePrefetch({
    episodes,
    currentEpisodeIndex,
    source: "srcA",
    id: "42",
    playing: false,
  });
  return null;
};

describe("视频缓存后台预取", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("去广告关闭时仍预取下一集 m3u8 本地副本", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        React.createElement(Harness, {
          episodes: [{ url: "https://cdn.example.com/vod/ep1.m3u8" }, { url: NEXT_M3U8 }],
          currentEpisodeIndex: 0,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2800));
    });
    expect(mockPrefetchFilteredPlaylist).toHaveBeenCalledWith(
      NEXT_M3U8,
      expect.any(String),
      { adBlock: false },
    );
    act(() => tree.unmount());
  }, 15000);

  it("unknown 网络类型（TV 以太网 / Web）下仍缓存下一集直链视频", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        React.createElement(Harness, {
          episodes: [{ url: "https://cdn.example.com/vod/ep0.m3u8" }, { url: NEXT_MP4 }],
          currentEpisodeIndex: 0,
        }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2800));
    });
    expect(mockCacheVideo).toHaveBeenCalledWith(expect.any(String), NEXT_MP4, expect.anything());
    act(() => tree.unmount());
  }, 15000);
});
