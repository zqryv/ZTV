/**
 * 电视源移植与溯源（v2.8.1 · 第十四轮）单元测试：
 *  - 内置快照 M3U 生成与解析一致性；
 *  - builtin:// 源加载不依赖任何网络请求；
 *  - 央视 HTML5 接口返回解析过滤（音频/伪 m3u8/非可信域）与 pa:// 双接口动态取流；
 *  - 内置源默认绑定、历史废弃源过滤、disabledBuiltinIds 防复活与用户自定义源共存。
 */
import {
  BUILTIN_TV_M3U_URL,
  BUILTIN_TV_SOURCE_ID,
  fetchCntvLiveUrls,
  extractCntvHlsUrls,
  getStaticStreamCandidates,
  isSafeCntvPlayUrl,
} from "@/services/liveTv";
import {
  buildLiveTvM3u,
  findChannelSourceEntry,
} from "@/services/liveTv";
import { fetchAndParseM3u, parseM3U, testM3uUrl } from "@/services/m3u";
import {
  normalizeLiveSourcesConfig,
  BUILTIN_TV_PRESET_SOURCE,
} from "@/constants/LiveSources";
import { LIVE_TV_CHANNELS } from "@/constants/LiveChannelSources";

describe("内置电视源与溯源（ck_tv 移植）", () => {
  it("内置频道表字段与溯源信息完整，M3U 快照可无损解析", () => {
    expect(LIVE_TV_CHANNELS.length).toBeGreaterThanOrEqual(50);
    const m3uText = buildLiveTvM3u();
    const parsed = parseM3U(m3uText);
    expect(parsed).toHaveLength(LIVE_TV_CHANNELS.length);
    parsed.forEach((ch, i) => {
      expect(ch.id).toBe(LIVE_TV_CHANNELS[i].tvgId);
      expect(ch.group).toBe(LIVE_TV_CHANNELS[i].group);
      expect(LIVE_TV_CHANNELS[i].origin).toBeTruthy();
      expect(LIVE_TV_CHANNELS[i].upstreamFileUrl).toContain(LIVE_TV_CHANNELS[i].upstreamCommit);
    });
  });

  it("builtin:// 快照加载与测试连接完全不发起网络请求", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    const list = await fetchAndParseM3u(BUILTIN_TV_M3U_URL);
    const res = await testM3uUrl(BUILTIN_TV_M3U_URL);
    expect(list).toHaveLength(LIVE_TV_CHANNELS.length);
    expect(res.ok).toBe(true);
    expect(res.channelCount).toBe(LIVE_TV_CHANNELS.length);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("静态候选线路去重且把当前频道地址放在首位", () => {
    const ch = LIVE_TV_CHANNELS[0];
    const list = getStaticStreamCandidates({ id: ch.tvgId, url: ch.url });
    expect(list[0]).toBe(ch.url);
    expect(new Set(list).size).toBe(list.length);
    const entry = findChannelSourceEntry({ id: ch.tvgId, url: "" });
    expect(entry?.tvgId).toBe(ch.tvgId);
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
  });

  it("默认配置绑定内置电视源；历史废弃源过滤并补位；删除内置源不复活；自定义源共存", () => {
    const fresh = normalizeLiveSourcesConfig(null);
    expect(fresh.sources).toHaveLength(1);
    expect(fresh.bindings).toEqual({ tv: BUILTIN_TV_SOURCE_ID, mtv: null });

    const legacy = normalizeLiveSourcesConfig({
      version: 1,
      sources: [{ id: "builtin-tv-cn", name: "旧", url: "https://a.example/x.m3u", createdAt: 1 }],
      bindings: { tv: "builtin-tv-cn", mtv: null },
    });
    expect(legacy.sources.some((s) => s.id === "builtin-tv-cn")).toBe(false);
    expect(legacy.bindings.tv).toBe(BUILTIN_TV_SOURCE_ID);

    const removed = normalizeLiveSourcesConfig({
      version: 1,
      sources: [],
      bindings: { tv: null, mtv: null },
      disabledBuiltinIds: [BUILTIN_TV_SOURCE_ID],
    });
    expect(removed.sources).toHaveLength(0);
    expect(removed.bindings.tv).toBeNull();

    // 显式清除绑定但保留源时不强行回绑
    const cleared = normalizeLiveSourcesConfig({
      version: 1,
      sources: [BUILTIN_TV_PRESET_SOURCE, { id: "u1", name: "自定义", url: "https://u.example/l.m3u", createdAt: 5 }],
      bindings: { tv: "u1", mtv: null },
    });
    expect(cleared.sources).toHaveLength(2);
    expect(cleared.bindings.tv).toBe("u1");
  });
});
