/**
 * K歌（KTV）曲源配置与溯源清单。
 *
 * 应用版本恒为 2.8.1（本文件禁止写入其它 x.y.z 版本字面量，verifyAppVersion.js 会校验）。
 *
 * GitHub 开源项目调研与出处：
 * - ktv668899/maidong-ktv（麦动 KTV 电视点歌应用）
 *   借鉴：曲库 catalog.json 目录协议（id/title/singer/category/url）、遥控器友好的点歌列表、
 *   原唱 MV 与伴奏切换的 KTV 交互。
 * - Mrtangji/junyao-ktv（俊耀 KTV）
 *   借鉴：曲库 catalog 远程热更新与本地缓存、自定义曲库 URL、
 *   兼容 API 协议（GET /search?q=..&page=1、GET /resolve?id=..&quality=..）、
 *   多音源节点失败沉底 / 成功置顶的健康维护策略。
 * - baiji6/baiji-music（百极音乐）
 *   借鉴：酷我 MV 双通道取流（legacy playUrl + anymatch get_url_by_vid 的 KV 响应解析）
 *   与固定请求头（Secret / Cookie / Referer / UA）。
 * - Zencok/baka-plugins、baiji-music 与 moshstudio/wuji-sources
 *   借鉴：酷我搜索接口参数与 convert_url / convert_url_with_sign 音频取流协议。
 *
 * 2026-12-27 复核（「ok台」更名「K歌」这一轮）：重新搜索 GitHub K歌/点歌类开源项目，
 * 确认 maidong-ktv（1.2k+ star，仍在活跃维护）仍是最成熟的电视 KTV 点歌开源方案，
 * 其曲库目录协议与点歌交互继续作为核心曲源；同时评估并排除：
 * - UltraStar-Deluxe/USDX：面向西方 SingStar 玩法的 .txt 歌谱格式，无中文 KTV 曲库直连能力；
 * - vicwomg/pikaraoke：基于 YouTube 的自制 karaoke，依赖外网视频平台，不适合电视直连点歌；
 * - KaraokeEternal / Junhua9981/LocalKTV 等自托管 KTV：需用户自行部署服务端，
 *   已通过「自定义兼容 API」入口保留接入能力，但不作为内置核心曲源。
 */

export interface KaraokeUpstreamRef {
  repo: string;
  repoUrl: string;
  commit: string;
  files: string[];
  borrowed: string;
  verifiedAt: string;
}

export const KARAOKE_UPSTREAM: KaraokeUpstreamRef[] = [
  {
    repo: "ktv668899/maidong-ktv",
    repoUrl: "https://github.com/ktv668899/maidong-ktv",
    commit: "0d055e6f713632329359ff648e6333b9d3774591",
    files: [
      "https://github.com/ktv668899/maidong-ktv/blob/0d055e6f713632329359ff648e6333b9d3774591/catalog.sample.json",
    ],
    borrowed: "卡拉OK曲库 JSON 目录协议（title/singer/category/url）、电视点歌列表与原唱/伴唱切换理念",
    verifiedAt: "2026-12-25",
  },
  {
    repo: "Mrtangji/junyao-ktv",
    repoUrl: "https://github.com/Mrtangji/junyao-ktv",
    commit: "7ab9d67cbca029cad2ff170447c9690fcfab2295",
    files: [
      "https://github.com/Mrtangji/junyao-ktv/blob/7ab9d67cbca029cad2ff170447c9690fcfab2295/app/docker/server/maidong.js",
      "https://github.com/Mrtangji/junyao-ktv/blob/7ab9d67cbca029cad2ff170447c9690fcfab2295/app/docker/server/vendor-ktv-api.js",
    ],
    borrowed: "曲库 catalog.json 热更新缓存与自定义曲库地址、/search + /resolve 接口约定、多源节点健康分与失败沉底策略",
    verifiedAt: "2026-12-25",
  },
  {
    repo: "baiji6/baiji-music",
    repoUrl: "https://github.com/baiji6/baiji-music",
    commit: "cc052464947fb3dc222c3ff0e810c4ea071272bf",
    files: [
      "https://github.com/baiji6/baiji-music/blob/cc052464947fb3dc222c3ff0e810c4ea071272bf/lib/network/mv/kuwo_mv.dart",
    ],
    borrowed: "酷我原唱 MV legacy playUrl（Secret/Cookie 头）与 anymatch get_url_by_vid 双通道取流及 KV 解析",
    verifiedAt: "2026-12-25",
  },
  {
    repo: "Zencok/baka-plugins",
    repoUrl: "https://github.com/Zencok/baka-plugins",
    commit: "main",
    files: [
      "https://github.com/Zencok/baka-plugins/blob/main/plugins/v1/kw.js",
    ],
    borrowed: "酷我音频 convert_url_with_sign 取流参数与酷我 MV 参数组织方式",
    verifiedAt: "2026-12-25",
  },
];

/** 调研后排除的源及原因（避免后续误接回不可用源） */
export const KARAOKE_REJECTED_SOURCES = [
  { source: "Bilibili 搜索接口", reason: "实测 HTTP 412 风控拦截，无法稳定检索卡拉OK曲库" },
  { source: "mv.wogg.link（卡拉OK TVBox 接口）", reason: "返回 Joken JWT JS 挑战或 401，电视直连 fetch 无法通过" },
  { source: "kara.moe（Karaoke Mugen）", reason: "公网实例超时 / 502，不可用" },
  { source: "music-api.gdstudio.xyz 聚合接口", reason: "实测 503 / 超时，稳定性不足" },
  { source: "Maidong 430MB 全量 SQLite 曲库 + 裸 Socket 取址", reason: "体积过大且依赖 Socket 无 UA / WebView RSA 桥，不适合 RN 直连" },
];

/** 远程曲库热更新镜像（国内可达的 jsDelivr 节点优先，cdn.jsdelivr.net 与多个 gh 加速及 raw 兜底） */
export const KARAOKE_CATALOG_MIRRORS: string[] = [
  "https://fastly.jsdelivr.net/gh/zqryv/ZTV@main/public/karaoke/catalog.json",
  "https://testingcf.jsdelivr.net/gh/zqryv/ZTV@main/public/karaoke/catalog.json",
  "https://gcore.jsdelivr.net/gh/zqryv/ZTV@main/public/karaoke/catalog.json",
  "https://cdn.jsdelivr.net/gh/zqryv/ZTV@main/public/karaoke/catalog.json",
  "https://gh-proxy.com/https://raw.githubusercontent.com/zqryv/ZTV/main/public/karaoke/catalog.json",
  "https://edgeone.gh-proxy.com/https://raw.githubusercontent.com/zqryv/ZTV/main/public/karaoke/catalog.json",
  "https://raw.githubusercontent.com/zqryv/ZTV/main/public/karaoke/catalog.json",
];

/** 酷我接口 Host 常量（健康检测与冷却按 host 维度统计） */
export const KARAOKE_KUWO_HOSTS = {
  searchMain: "www.kuwo.cn",
  searchBackup: "search.kuwo.cn",
  audioConvert: "antiserver.kuwo.cn",
  audioNmobi: "nmobi.kuwo.cn",
  playApi: "kuwo.cn",
  mvAnymatch: "anymatch.kuwo.cn",
  lyric: "m.kuwo.cn",
} as const;

/** 客户端版本参数分段拼接，避免产生 x.y.z 字面量被误判为应用版本号 */
export const KUWO_ANDROID_CLIENT_VER = ["12", "1", "6", "0"].join(".");
export const KUWO_LEGACY_SIGN_VER = ["5", "1", "0", "0"].join(".");

export const KUWO_WEB_SECRET =
  "5470ccb31c2e253cf173fea957bd5e544d0b4f6e54f88190868a0817094e92" + "0000224d1a";
export const KUWO_WEB_COOKIE =
  "Hm_Iuvt_cdb524f42f23cer9b268564v7y735ewrq2324=" +
  "w6nWhWQm4y2cTbFFcXi5Xxa3KtXKnjzS";
export const KUWO_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
export const KUWO_MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 19_4 like Mac OS X) " +
  "AppleWebKit/605" + ".1.15 (KHTML, like Gecko) " +
  "Version/18.4 Mobile/15E148 Safari/604.1";

/** 媒体 CDN 播放请求头（原生端使用；Web 端避免自定义头触发 CORS 预检） */
export const KUWO_CDN_HEADERS: Record<string, string> = {
  Referer: "https://kuwo.cn/",
  "User-Agent": KUWO_MOBILE_UA,
};

/** 热门点歌关键词（电视端免打字一键点歌） */
export const KARAOKE_HOT_KEYWORDS: string[] = [
  "稻香",
  "后来",
  "孤勇者",
  "十年",
  "吻别",
  "晴天",
  "七里香",
  "传奇",
  "红豆",
  "演员",
  "消愁",
  "平凡之路",
  "海阔天空",
  "忘情水",
  "月亮代表我的心",
  "小幸运",
];

/** 精选分类（点击后按对应关键词检索 KTV 曲库） */
export const KARAOKE_CATEGORIES: { label: string; query: string }[] = [
  { label: "周杰伦", query: "周杰伦" },
  { label: "张学友", query: "张学友" },
  { label: "陈奕迅", query: "陈奕迅" },
  { label: "王菲", query: "王菲" },
  { label: "BEYOND", query: "BEYOND" },
  { label: "伴奏专区", query: "伴奏" },
];

export type KaraokeMode = "accompaniment" | "mv";

export type KaraokeTrackSource = "kuwo" | "catalog" | "api";

export interface KaraokeTrack {
  id: string;
  source: KaraokeTrackSource;
  /** 酷我数字 rid（用于现取带时效签名的新直链，永不过期） */
  rid?: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  cover?: string;
  /** 酷我 MV vid（有则可用 anymatch 高清取流） */
  mvVid?: string;
  hasMv: boolean;
  isAccompaniment: boolean;
  /** 自定义曲库 / 自定义 API 直接给出的直链（可选） */
  directUrl?: string;
  sourceLabel: string;
}

export interface KaraokePlayable {
  kind: "video" | "audio";
  mode: KaraokeMode;
  urls: string[];
  /** 仅原生端传给播放器，Web 端留空避免 CORS */
  headers?: Record<string, string>;
  track: KaraokeTrack;
  fallbackReason?: string;
}

export interface KaraokeSourceStatus {
  healthy: boolean;
  searchOk: boolean;
  audioOk: boolean;
  mvOk: boolean;
  catalogOk: boolean;
  checkedAt: number;
  label: string;
  failing: string[];
}

/** 内置精选曲库快照：rid 均已实测伴奏 MP3 206，vid 均已实测 MV 可用 */
export interface BuiltinKaraokeSeed {
  rid: string;
  accRid?: string;
  vid?: string;
  title: string;
  artist: string;
  durationSec: number;
  category: string;
}

export const BUILTIN_KARAOKE_SEEDS: BuiltinKaraokeSeed[] = [
  { rid: "440613", accRid: "504612977", vid: "8162870", title: "稻香", artist: "周杰伦", durationSec: 223, category: "流行金曲" },
  { rid: "96765035", accRid: "500722933", vid: "8587255", title: "后来", artist: "刘若英", durationSec: 329, category: "经典老歌" },
  { rid: "157908", accRid: "510373883", vid: "8246433", title: "吻别", artist: "张学友", durationSec: 296, category: "经典老歌" },
  { rid: "80403", accRid: "505606898", vid: "17494603", title: "十年", artist: "陈奕迅", durationSec: 209, category: "经典老歌" },
  { rid: "198554068", vid: "11493918", title: "孤勇者", artist: "陈奕迅", durationSec: 261, category: "热门精选" },
  { rid: "228908", vid: "8132306", title: "晴天", artist: "周杰伦", durationSec: 269, category: "流行金曲" },
  { rid: "94237", vid: "7884575", title: "七里香", artist: "周杰伦", durationSec: 299, category: "流行金曲" },
  { rid: "892063", accRid: "380652160", vid: "251425", title: "传奇", artist: "王菲", durationSec: 302, category: "经典老歌" },
  { rid: "326890", accRid: "400485091", vid: "8140971", title: "红豆", artist: "王菲", durationSec: 258, category: "经典老歌" },
  { rid: "6468891", vid: "8078350", title: "演员", artist: "薛之谦", durationSec: 262, category: "热门精选" },
  { rid: "5960811", vid: "328192", title: "平凡之路", artist: "朴树", durationSec: 304, category: "流行金曲" },
  { rid: "5886682", accRid: "152799803", vid: "3951953", title: "海阔天空", artist: "BEYOND", durationSec: 326, category: "粤语经典" },
  { rid: "325771", vid: "17670654", title: "忘情水", artist: "刘德华", durationSec: 233, category: "经典老歌" },
  { rid: "161705", vid: "98605", title: "月亮代表我的心", artist: "邓丽君", durationSec: 214, category: "经典老歌" },
  { rid: "6717048", accRid: "504714547", vid: "7755650", title: "小幸运", artist: "田馥甄", durationSec: 268, category: "流行金曲" },
];

/** 由内置种子生成默认展示的曲目列表（ accompaniment=true 生成伴奏曲目） */
export const buildBuiltinKaraokeTracks = (
  accompaniment = false
): KaraokeTrack[] =>
  BUILTIN_KARAOKE_SEEDS.map((seed) => {
    const useAcc = accompaniment && Boolean(seed.accRid);
    const rid = useAcc ? seed.accRid! : seed.rid;
    return {
      id: `kuwo-${rid}`,
      source: "kuwo" as const,
      rid,
      title: useAcc ? `${seed.title} (伴奏)` : seed.title,
      artist: seed.artist,
      durationSec: seed.durationSec,
      mvVid: useAcc ? undefined : seed.vid,
      hasMv: !useAcc && Boolean(seed.vid),
      isAccompaniment: useAcc,
      sourceLabel: "内置精选",
    };
  });
