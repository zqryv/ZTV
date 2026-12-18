/**
 * 歌曲统一检索测试（搜索页接入在线音乐）。
 */
import type { MusicTrack } from "@/constants/AudioLibrary";
import { filterRelevantSongs, scoreSong, searchSongHits } from "../songs";

const mockSearchAcrossProviders = jest.fn();

jest.mock("@/services/musicApi", () => ({
  searchAcrossProviders: (...args: unknown[]) => mockSearchAcrossProviders(...args),
}));

const song = (title: string, artist = "某歌手", over: Partial<MusicTrack> = {}): MusicTrack => ({
  id: `${title}-${artist}`,
  title,
  artist,
  url: "",
  accent: "#00E6A8",
  provider: "netease",
  providerId: `${title}-${artist}`,
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe("scoreSong / filterRelevantSongs", () => {
  it("歌名精确命中 > 前缀 > 包含 > 歌手命中", () => {
    const exact = scoreSong(song("晴天"), "晴天");
    const prefix = scoreSong(song("晴天娃娃"), "晴天");
    const contains = scoreSong(song("我的晴天"), "晴天");
    const artist = scoreSong(song("告白气球", "周杰伦"), "周杰伦");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(contains);
    expect(artist).toBeGreaterThan(0);
  });

  it("过滤掉与关键词毫无关系的歌曲并按相关度排序", () => {
    const tracks = [
      song("完全无关的曲子", "陌生人"),
      song("晴天", "周杰伦"),
      song("晴天娃娃", "某人"),
    ];
    const out = filterRelevantSongs(tracks, "晴天");
    expect(out.map((t) => t.title)).toEqual(["晴天", "晴天娃娃"]);
  });

  it("按歌手搜索能命中歌手字段", () => {
    const out = filterRelevantSongs(
      [song("七里香", "周杰伦"), song("晴天", "周杰伦"), song("无关", "别人")],
      "周杰伦",
    );
    expect(out).toHaveLength(2);
    expect(out.every((t) => t.artist === "周杰伦")).toBe(true);
  });
});

describe("searchSongHits", () => {
  it("空关键词不发请求", async () => {
    await expect(searchSongHits("   ")).resolves.toEqual([]);
    expect(mockSearchAcrossProviders).not.toHaveBeenCalled();
  });

  it("并发曲库结果经相关度过滤后返回", async () => {
    mockSearchAcrossProviders.mockResolvedValue([
      song("晴天", "周杰伦"),
      song("晴天娃娃", "某人"),
      song("无关", "别人"),
    ]);
    const out = await searchSongHits("晴天");
    expect(mockSearchAcrossProviders).toHaveBeenCalledWith("晴天", undefined, 30);
    expect(out.map((t) => t.title)).toEqual(["晴天", "晴天娃娃"]);
  });

  it("曲库接口抛错时降级为空列表，不影响搜索页其它结果", async () => {
    mockSearchAcrossProviders.mockRejectedValue(new Error("down"));
    await expect(searchSongHits("晴天")).resolves.toEqual([]);
  });

  it("曲库卡住时超时判死，不让搜索页一直等待", async () => {
    mockSearchAcrossProviders.mockImplementation(() => new Promise(() => {}));
    const out = await searchSongHits("晴天", { timeoutMs: 30 });
    expect(out).toEqual([]);
  }, 10000);

  it("已取消的信号不再返回结果", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(searchSongHits("晴天", { signal: controller.signal })).resolves.toEqual([]);
    expect(mockSearchAcrossProviders).not.toHaveBeenCalled();
  });
});
