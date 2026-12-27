/**
 * 电视源通用能力单元测试（v2.8.1 · CK-TV 移植绑定源移除后）：
 *  - M3U 文本组装与解析一致性（用户自定义源）；
 *  - 候选线路去重；
 *  - 央视 HTML5 接口返回解析过滤（音频/伪 m3u8/非可信域）与 pa:// 双接口动态取流；
 *  - 默认配置不预置任何源、历史废弃源过滤、用户自定义源与绑定保留。
 */
import {
  buildLiveTvM3u,
  fetchCntvLiveUrls,
  extractCntvHlsUrls,
  getStaticStreamCandidates,
  isSafeCntvPlayUrl,
  isValidCntvCode,
} from "@/services/liveTv";
import { fetchAndParseM3u, parseM3U, testM3uUrl } from "@/services/m3u";
import { normalizeLiveSourcesConfig } from "@/constants/LiveSources";

const SAMPLE_CHANNELS = [
  { tvgId: "cctv1", name: "CCTV-1 综合", group: "央视", url: "https://example.com/cctv1.m3u8" },
  { tvgId: "hunan", name: "湖南卫视", group: "卫视", url: "https://example.com/hn.m3u8", urls: ["https://example.com/hn-bak.m3u8"] },
];

describe("电视源通用能力（用户自定义 M3U）", () => {
  it("M3U 文本组装可被 parseM3U 无损解析（名称/分组/ID 一致）", () => {
    const m3uText = buildLiveTvM3u(SAMPLE_CHANNELS);
    expect(m3uText.startsWith("#EXTM3U")).toBe(true);
    const parsed = parseM3U(m3uText);
    expect(parsed).toHaveLength(SAMPLE_CHANNELS.length);
    parsed.forEach((ch, i) => {
      expect(ch.id).toBe(SAMPLE_CHANNELS[i].tvgId);
      expect(ch.name).toBe(SAMPLE_CHANNELS[i].name);
      expect(ch.group).toBe(SAMPLE_CHANNELS[i].group);
    });
  });

  it("静态候选线路去重且把当前频道地址放在首位", () => {
    const list = getStaticStreamCandidates({
      id: "hunan",
      url: "https://example.com/hn.m3u8",
      urls: ["https://example.com/hn.m3u8", "https://example.com/hn-bak.m3u8", "ftp://bad"],
    });
    expect(list[0]).toBe("https://example.com/hn.m3u8");
    expect(list).toContain("https://example.com/hn-bak.m3u8");
    expect(list).not.toContain("ftp://bad");
    expect(new Set(list).size).toBe(list.length);
  });

  it("用户远程 M3U 源正常拉取解析；测试连接返回频道数", async () => {
    const m3uText = buildLiveTvM3u(SAMPLE_CHANNELS);
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => m3uText,
    })) as unknown as typeof fetch;
    const originalFetch = global.fetch;
    global.fetch = mockFetch;
    try {
      const channels = await fetchAndParseM3u("https://user.example/live.m3u8");
      expect(channels).toHaveLength(SAMPLE_CHANNELS.length);
      const res = await testM3uUrl("https://user.example/live.m3u8", 5000);
      expect(res.ok).toBe(true);
      expect(res.channelCount).toBe(SAMPLE_CHANNELS.length);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("央视接口解析过滤 /audio/ 音频流、png 伪 m3u8、http 与非白名单主机", () => {
    expect(isSafeCntvPlayUrl("https://wstvcpudtxy.liveplay.myqcloud.com/a/index.m3u8?contentid=1")).toBe(true);
    expect(isSafeCntvPlayUrl("https://pic.v.myalicdn.com/audio/a.m3u8")).toBe(false);
    expect(isSafeCntvPlayUrl("https://pic.v.myalicdn.com/pic/a.png")).toBe(false);
    expect(isSafeCntvPlayUrl("http://wstvcpudtxy.liveplay.myqcloud.com/a.m3u8")).toBe(false);
    expect(isSafeCntvPlayUrl("https://evil.example.com/a.m3u8")).toBe(false);

    const text = `var html5VideoData = '{"hls_url":{"hls1":"https://a.liveplay.myqcloud.com/v.m3u8","hls2":"https://a.liveplay.myqcloud.com/v.m3u8","hls6":"https://a.liveplay.myqcloud.com/audio/v.m3u8"}}';getHtml5VideoData(html5VideoData);`;
    expect(extractCntvHlsUrls(text)).toEqual(["https://a.liveplay.myqcloud.com/v.m3u8"]);
  });

  it("pa:// 动态取流保持频道号不编码、带官方 Referer、合并去重，异常时返回空数组", async () => {
    const bodies = [
      `var x = '{"hls_url":{"hls1":"https://wstvcpudtxy.liveplay.myqcloud.com/a.m3u8","hls6":"https://a.myalicdn.com/audio/a.m3u8"}}';`,
      `{"hls_url":{"hls1":"https://wstvcpudtxy.liveplay.myqcloud.com/a.m3u8","hls2":"https://wstvcpudtxy.liveplay.myqcloud.com/b.m3u8"}}`,
    ];
    let bodyIdx = 0;
    const mockFn = jest.fn(async (_url: any, _init: any) => ({
      ok: true,
      text: async () => bodies[bodyIdx++] || bodies[1],
    }));
    const mockFetch = mockFn as unknown as typeof fetch;

    const urls = await fetchCntvLiveUrls("pa://cctv_p2p_hddongfang", 2000, mockFetch);
    expect(urls).toEqual([
      "https://wstvcpudtxy.liveplay.myqcloud.com/a.m3u8",
      "https://wstvcpudtxy.liveplay.myqcloud.com/b.m3u8",
    ]);
    const calls = mockFn.mock.calls;
    expect(calls.length).toBe(2);
    expect(String(calls[0][0])).toContain("channel=pa://cctv_p2p_hddongfang&client=html5");
    expect(String(calls[0][0])).not.toContain("pa%3A");
    expect((calls[0][1] as RequestInit).headers).toMatchObject({ Referer: "https://tv.cctv.com/" });

    const failFetch = jest.fn(async () => { throw new Error("network down"); }) as unknown as typeof fetch;
    await expect(fetchCntvLiveUrls("pa://cctv_p2p_hdtest", 100, failFetch)).resolves.toEqual([]);
    await expect(fetchCntvLiveUrls("bad-code", 100, mockFetch)).resolves.toEqual([]);
    expect(isValidCntvCode("pa://cctv_p2p_hd4k")).toBe(true);
    expect(isValidCntvCode("builtin://tv-cktv")).toBe(false);
  });

  it("默认配置不预置任何源；历史废弃源过滤；用户自定义源与绑定保留", () => {
    const fresh = normalizeLiveSourcesConfig(null);
    expect(fresh.sources).toHaveLength(0);
    expect(fresh.bindings).toEqual({ tv: null, mtv: null });

    const legacy = normalizeLiveSourcesConfig({
      version: 1,
      sources: [{ id: "builtin-tv-cn", name: "旧", url: "https://a.example/x.m3u", createdAt: 1 }],
      bindings: { tv: "builtin-tv-cn", mtv: null },
    });
    expect(legacy.sources.some((s) => s.id === "builtin-tv-cn")).toBe(false);
    expect(legacy.bindings.tv).toBeNull();

    // CK-TV 移植绑定源 id 也不再作为有效内置源出现
    const cktv = normalizeLiveSourcesConfig({
      version: 1,
      sources: [{ id: "preset-tv-cktv", name: "内置", url: "builtin://tv-cktv", createdAt: 0 }],
      bindings: { tv: "preset-tv-cktv", mtv: null },
    });
    expect(cktv.sources).toHaveLength(0);
    expect(cktv.bindings.tv).toBeNull();

    // 用户自定义源保留且绑定生效
    const user = normalizeLiveSourcesConfig({
      version: 1,
      sources: [
        { id: "u1", name: "我的源", url: "https://u.example/l.m3u", createdAt: 5 },
        { id: "u1", name: "重复", url: "https://other.example/l.m3u", createdAt: 6 },
      ],
      bindings: { tv: "u1", mtv: null },
    });
    expect(user.sources).toHaveLength(1);
    expect(user.sources[0].name).toBe("我的源");
    expect(user.bindings.tv).toBe("u1");
  });
});