/**
 * ok台卡拉OK曲源服务单元测试（注入 mock fetch，覆盖搜索、伴奏三层兜底、MV 双通道与降级、LRC、曲库镜像故障切换、源健康）。
 */
import {
  __resetKaraokeForTests,
  checkKaraokeSourceHealth,
  fetchKaraokeLyrics,
  parseCatalogPayload,
  parseKuwoKvResponse,
  parseLrc,
  refreshKaraokeCatalog,
  resolveKaraokePlayable,
  resolveKuwoAudioUrls,
  resolveKuwoMvUrls,
  searchKaraokeTracks,
} from "../karaoke";
import { KaraokeTrack } from "@/constants/KaraokeConfig";

const jsonRes = (obj: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(obj),
});

const textRes = (text: string, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => text,
});

describe("services/karaoke 卡拉OK曲源引擎", () => {
  beforeEach(() => {
    __resetKaraokeForTests();
  });

  it("主搜索解析 MUSICRID / mvpayinfo.vid / 实体，伴奏模式优先伴奏并惩罚 DJ 曲目", async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("searchMusicBykeyWord")) {
        return jsonRes({
          abslist: [
            { MUSICRID: "MUSIC_999", SONGNAME: "稻香 DJ舞曲版", ARTIST: "DJ某某", DURATION: "210", mvpayinfo: { vid: "123" } },
            { MUSICRID: "MUSIC_440613", SONGNAME: "稻香", ARTIST: "周杰伦", DURATION: "223", mvpayinfo: { vid: "8162870" } },
            { MUSICRID: "MUSIC_504612977", SONGNAME: "稻香 &nbsp;(伴奏)", ARTIST: "周杰伦", DURATION: "216", mvpayinfo: { vid: "0" } },
          ],
        });
      }
      if (url.includes("catalog.json")) {
        return jsonRes({ songs: [] });
      }
      throw new Error("unexpected url: " + url);
    });

    const res = await searchKaraokeTracks("稻香 伴奏", { prefer: "accompaniment", fetchImpl });
    expect(res.tracks.length).toBe(3);
    expect(res.tracks[0].rid).toBe("504612977");
    expect(res.tracks[0].isAccompaniment).toBe(true);
    expect(res.tracks[0].title).toBe("稻香 (伴奏)");
    expect(res.tracks[2].title).toContain("DJ");
  });

  it("主搜索失败自动回退 search.kuwo.cn 单引号伪 JSON 备用搜索", async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("searchMusicBykeyWord")) return textRes("Bad Gateway", 502);
      if (url.includes("search.kuwo.cn/r.s")) {
        return textRes("{'TOTAL':'5','abslist':[{'MUSICRID':'MUSIC_157908','SONGNAME':'吻别','ARTIST':'张学友','DURATION':'296','MVFLAG':'1'}]}");
      }
      if (url.includes("catalog.json")) return jsonRes({ songs: [] });
      throw new Error("unexpected");
    });
    const res = await searchKaraokeTracks("吻别", { prefer: "mv", fetchImpl });
    expect(res.sources).toContain("酷我备用搜索");
    expect(res.tracks[0].rid).toBe("157908");
    expect(res.tracks[0].hasMv).toBe(true);
  });

  it("伴奏取流三层兜底：antiserver 失败时用 nmobi 签名接口并统一升级 https", async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("antiserver.kuwo.cn")) return textRes("fail", 200);
      if (url.includes("nmobi.kuwo.cn/mobi.s")) {
        return jsonRes({ code: 200, data: { url: "http://kw-bj.kuwo.cn/track/a.mp3?sig=xyz" } });
      }
      if (url.includes("type=music")) {
        return jsonRes({ code: 200, data: { url: "http://kw-bj.kuwo.cn/track/b.mp3" } });
      }
      return textRes("", 404);
    });
    const urls = await resolveKuwoAudioUrls("504612977", fetchImpl);
    expect(urls.length).toBe(2);
    expect(urls[0]).toBe("https://kw-bj.kuwo.cn/track/a.mp3?sig=xyz");
    expect(urls.every((u) => u.startsWith("https://"))).toBe(true);
  });

  it("MV 取流支持 anymatch KV 与 legacy playUrl，单曲 MV 下线 code=-1001 时自动降级伴奏", async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("anymatch.kuwo.cn")) {
        return textRes("url=http://kw-er.kuwo.cn/mv/a.mp4?e=123&token=abc\nformat=mp4\nquality=SMP4HV\n");
      }
      if (url.includes("type=mv")) {
        return jsonRes({ code: -1001, message: "该MV已下线" });
      }
      if (url.includes("anti.s")) {
        return textRes("https://kw-bj.kuwo.cn/acc.mp3?e=999");
      }
      if (url.includes("nmobi.kuwo.cn") || url.includes("type=music")) {
        return jsonRes({ code: 200, data: { url: "https://kw-bj.kuwo.cn/acc2.mp3" } });
      }
      return textRes("", 404);
    });

    expect(parseKuwoKvResponse("url=http://x.mp4\nquality=MP4HV\n")).toEqual({
      url: "http://x.mp4",
      quality: "MP4HV",
    });

    const mvUrls = await resolveKuwoMvUrls("440613", "8162870", fetchImpl);
    expect(mvUrls).toEqual(["https://kw-er.kuwo.cn/mv/a.mp4?e=123&token=abc"]);

    // playUrl -1001 + anymatch 也失败时 → 自动降级伴奏并返回 fallbackReason
    const offlineFetch = jest.fn(async (url: string) => {
      if (url.includes("playUrl") && url.includes("type=mv")) return jsonRes({ code: -1001 });
      if (url.includes("anymatch")) return textRes("code=404\n");
      if (url.includes("anti.s")) return textRes("https://kw-bj.kuwo.cn/only-acc.mp3");
      return jsonRes({ code: 200, data: {} });
    });
    const track: KaraokeTrack = {
      id: "kuwo-440613",
      source: "kuwo",
      rid: "440613",
      title: "稻香",
      artist: "周杰伦",
      durationSec: 223,
      hasMv: true,
      isAccompaniment: false,
      sourceLabel: "酷我",
    };
    const playable = await resolveKaraokePlayable(track, "mv", offlineFetch);
    expect(playable.kind).toBe("audio");
    expect(playable.mode).toBe("accompaniment");
    expect(playable.fallbackReason).toContain("伴奏");
    expect(playable.urls[0]).toBe("https://kw-bj.kuwo.cn/only-acc.mp3");
  });

  it("parseLrc 解析时间轴并排序；伴奏曲目歌词在酷我返回暂无字幕时自动兜底网易云原唱 LRC", async () => {
    const lines = parseLrc("[ti:稻香]\n[00:12.50]第一句\n[00:03.20]开头\n[00:05]第二句");
    expect(lines.map((l) => l.text)).toEqual(["开头", "第二句", "第一句"]);
    expect(lines[2].timeMs).toBe(12500);

    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("songinfoandlrc")) {
        return jsonRes({ data: { lrclist: [{ lineLyric: "本节目暂无字幕", time: "0.0" }] } });
      }
      if (url.includes("music.163.com/api/search/get/web")) {
        expect(decodeURIComponent(url)).toContain("稻香 周杰伦");
        return jsonRes({ result: { songs: [{ id: 186016 }] } });
      }
      if (url.includes("music.163.com/api/song/lyric")) {
        return jsonRes({ lrc: { lyric: "[00:00.00]对这个世界如果你有太多的抱怨\n[00:05.00]跌倒了就不敢继续往前走\n[00:10.00]为什么人要这么的脆弱堕落" } });
      }
      return textRes("", 404);
    });

    const lyric = await fetchKaraokeLyrics(
      {
        id: "kuwo-504612977",
        source: "kuwo",
        rid: "504612977",
        title: "稻香 (伴奏)",
        artist: "周杰伦",
        durationSec: 216,
        hasMv: false,
        isAccompaniment: true,
        sourceLabel: "酷我伴奏",
      },
      fetchImpl
    );
    expect(lyric.source).toBe("netease");
    expect(lyric.lines.length).toBe(3);
    expect(lyric.lines[0].text).toContain("对这个世界");
  });

  it("远程曲库多镜像故障自动切换并记忆可用镜像；支持 Maidong 曲库格式", async () => {
    expect(parseCatalogPayload([{ title: "晴天", singer: "周杰伦", rid: "228908" }]).length).toBe(1);

    const requested: string[] = [];
    const fetchImpl = jest.fn(async (url: string) => {
      requested.push(url);
      if (url.includes("jsdelivr.net")) return textRes("Not Found", 404);
      if (url.includes("gh-proxy.com/")) {
        return jsonRes({ songs: [{ id: "1", title: "十年", singer: "陈奕迅", kuwoRid: "80403" }] });
      }
      return textRes("Not Found", 404);
    });

    const first = await refreshKaraokeCatalog({ force: true, fetchImpl });
    expect(first.fromCache).toBe(false);
    expect(first.tracks[0].rid).toBe("80403");
    expect(first.origin).toContain("gh-proxy.com");

    requested.length = 0;
    const second = await refreshKaraokeCatalog({ force: true, fetchImpl });
    expect(second.origin).toBe(first.origin);
    // 第二次首选上次成功的镜像（替换失效地址）
    expect(requested[0]).toBe(first.origin);
  });

  it("源健康检测生成可用性报告并按 5 分钟节流（force 可手动复检）", async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.includes("searchMusicBykeyWord")) return jsonRes({ abslist: [{ MUSICRID: "MUSIC_504612977", SONGNAME: "稻香 (伴奏)", ARTIST: "周杰伦" }] });
      if (url.includes("anti.s")) return textRes("https://kw-bj.kuwo.cn/acc.mp3");
      if (url.includes("nmobi") || url.includes("type=music")) return jsonRes({ code: -1 });
      if (url.includes("type=mv")) return jsonRes({ code: 200, data: { url: "https://kw-bj.kuwo.cn/mv.mp4" } });
      if (url.includes("catalog.json")) return jsonRes({ songs: [{ title: "稻香", singer: "周杰伦", kuwoRid: "440613" }] });
      return textRes("", 404);
    });

    const s1 = await checkKaraokeSourceHealth({ force: true, fetchImpl });
    expect(s1.searchOk && s1.audioOk && s1.mvOk && s1.catalogOk).toBe(true);
    expect(s1.healthy).toBe(true);

    const callsBefore = fetchImpl.mock.calls.length;
    const s2 = await checkKaraokeSourceHealth({ force: false, fetchImpl });
    expect(s2.checkedAt).toBe(s1.checkedAt);
    expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  });
});
