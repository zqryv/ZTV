/**
 * 在线音源回归测试（v2.8.1 重写）。
 *
 * 覆盖三件曾经出过问题的事：
 *  1) 曲库检索结果能否映射为可播放条目（旧版只有 iTunes 试听，中国区恒空）；
 *  2) 取流失败时是否按码率降级、以及最终能否给出可读错误；
 *  3) 在线电台的流地址清洗与排序（旧版把 http / m3u8 全部过滤掉，导致「加载不到电台」）。
 */
import { parseLrc, resolveStream, searchSongs } from "@/services/musicApi";
import { loadOnlineStations } from "@/services/onlineMusic";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

const jsonResponse = (body: unknown) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(body),
});

describe("musicApi 曲库检索", () => {
  it("把 Meting 检索结果映射为带曲库 id 的曲目", async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse([
        {
          id: 186016,
          name: "晴天",
          artist: ["周杰伦"],
          album: "叶惠美",
          pic_id: "109951163",
          lyric_id: "186016",
          url_id: "186016",
          source: "netease",
        },
      ]),
    ) as any;

    const tracks = await searchSongs("晴天", "netease", 10);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      id: "netease-186016",
      title: "晴天",
      artist: "周杰伦",
      provider: "netease",
      providerId: "186016",
      // 检索阶段不取流，地址为空，播放时再解析
      url: "",
    });
  });

  it("上游返回 HTML 错误页时返回空结果而不是脏数据", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "<!DOCTYPE html><html>blocked</html>",
    })) as any;

    // 契约：检索永不抛错（否则页面只能整页报错），失败即空数组
    await expect(searchSongs("晴天", "netease", 10)).resolves.toEqual([]);
  });

  it("聚合接口 429 时自动切到原生直连，仍能搜到歌", async () => {
    global.fetch = jest.fn(async (url: any) => {
      const target = String(url);
      if (target.includes("music-api.gdstudio.xyz")) {
        return { ok: false, status: 429, text: async () => "rate limited" };
      }
      if (target.includes("music.163.com/api/search")) {
        return jsonResponse({
          result: {
            songs: [
              {
                id: 186016,
                name: "晴天",
                duration: 269000,
                artists: [{ name: "周杰伦" }],
                album: { name: "叶惠美" },
              },
            ],
          },
        });
      }
      // 酷我检索直接失败，验证单源失败不影响整体
      return { ok: false, status: 502, text: async () => "bad gateway" };
    }) as any;

    const tracks = await searchSongs("晴天", "netease", 10);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      title: "晴天",
      artist: "周杰伦",
      provider: "netease",
      providerId: "186016",
      url: "",
    });
  });
});

describe("musicApi 取流降级", () => {
  it("无损取不到时自动降到 320K，并把命中码率带回来", async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      calls.push(String(url));
      const br = new URL(String(url)).searchParams.get("br");
      if (br === "999") return jsonResponse({ url: null });
      return jsonResponse({ url: "https://cdn.example.com/a.mp3", br: 320 });
    }) as any;

    const stream = await resolveStream(
      { title: "晴天", artist: "周杰伦", provider: "netease", providerId: "186016" },
      "999",
    );
    expect(stream.url).toBe("https://cdn.example.com/a.mp3");
    expect(stream.quality).toBe("320");
    expect(stream.bitrate).toBe(320);
    expect(calls.some((url) => url.includes("br=999"))).toBe(true);
    expect(calls.some((url) => url.includes("br=320"))).toBe(true);
  });

  it("全部码率都失败时给出可读错误，而不是返回空地址", async () => {
    global.fetch = jest.fn(async () => jsonResponse({ url: null })) as any;

    await expect(
      resolveStream({ title: "不存在", artist: "无", provider: "netease", providerId: "0" }, "320"),
    ).rejects.toThrow(/暂无可播放地址/);
  });
});

describe("LRC 解析", () => {
  it("解析时间轴、offset 与翻译行", () => {
    const raw = "[offset:-500]\n[00:01.50]第一句\n[00:03.00][00:05.00]重复句";
    const translated = "[00:01.50]first line";
    const lines = parseLrc(raw, translated);

    expect(lines).toHaveLength(3);
    // offset -500ms 生效
    expect(lines[0]).toEqual({ time: 1000, text: "第一句\nfirst line" });
    expect(lines[1].time).toBe(2500);
    expect(lines[2].time).toBe(4500);
  });

  it("没有时间标签时返回空数组", () => {
    expect(parseLrc("纯文本歌词")).toEqual([]);
  });
});

describe("在线电台目录", () => {
  it("保留 http 与 m3u8 流，过滤 .pls，并按质量排序 + 同名去重", async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse([
        {
          stationuuid: "a",
          name: "City Radio",
          url_resolved: "http://low.example.com/stream.mp3",
          codec: "MP3",
          bitrate: 64,
          tags: "pop",
          votes: 10,
        },
        {
          stationuuid: "b",
          name: "City Radio",
          url_resolved: "https://high.example.com/stream.mp3",
          codec: "MP3",
          bitrate: 320,
          tags: "pop",
          votes: 900,
        },
        {
          stationuuid: "c",
          name: "HLS Radio",
          url_resolved: "https://hls.example.com/live.m3u8",
          codec: "AAC",
          bitrate: 128,
          tags: "news",
          votes: 100,
        },
        {
          stationuuid: "d",
          name: "Playlist Radio",
          url_resolved: "https://bad.example.com/list.pls",
          codec: "MP3",
          bitrate: 128,
          tags: "pop",
        },
      ]),
    ) as any;

    const stations = await loadOnlineStations("全部", "全部", 10);
    const names = stations.map((s) => s.name);

    expect(names).not.toContain("Playlist Radio");
    expect(names).toContain("HLS Radio");
    // 同名只留一条，且是质量更高的 https 流
    expect(names.filter((n) => n === "City Radio")).toHaveLength(1);
    const city = stations.find((s) => s.name === "City Radio");
    expect(city?.url).toContain("https://high.example.com");
  });
});
