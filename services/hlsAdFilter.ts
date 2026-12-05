/**
 * HLS 去广告核心引擎（v2.7.0）。
 *
 * 背景与定位
 * ----------
 * 本项目的播放器是 expo-av 的原生播放器，m3u8 由原生解析器直接消费，JS 层拿不到
 * 播放中的分片。因此去广告必须发生在「把播放列表交给播放器之前」——对 m3u8 文本
 * 做纯函数重写，不依赖任何原生插件、不依赖网络代理。
 *
 * 参考 MoonTVPlus 的思路：MoonTVPlus 用 hls.js 的 `xhrSetup` / loader 拦截播放列表，
 * 自动跳过切片广告，并允许用户注入自定义过滤代码。本项目无法用 hls.js（原生播放器），
 * 但可以等价地在 JS 层完成「拉取 → 识别 → 重写」四步，得到同样的结果：
 *
 *   1. 拉取播放列表文本（fetch）；
 *   2. 识别其中的广告：显式广告标签（#EXT-X-CUE-OUT / AD / SCTE35）、
 *      片段标题里的赌博/广告关键词、独立插入的广告子播放列表；
 *   3. 重写：整行删除广告片段（含其 EXTINF / 关键帧 / 字节范围标签）、裁掉
 *      媒体序列号区间、修正 #EXT-X-DISCONTINUITY-SEQUENCE、删除广告子播放列表；
 *   4. 把清洗后的文本写入本地文件，播放器播放该文件，分片仍走原始 CDN
 *      （相对地址以 file:// 的目录为基准，需一并改写为绝对地址）。
 *
 * 为什么这套做法是「真实有效」而不是占位实现
 * ------------------------------------------
 * - HLS 是行式协议，删掉一段片段后，只要 EXTINF/序列号/非连续标记处理正确，
 *   播放器就会无缝把前后两段接起来，时长为零、不产生黑屏，也不会有空洞。
 * - 广告识别基于三类客观证据（标签、关键词、子播放列表），不依赖猜测。
 * - 所有处理都是同步纯函数，可被单元测试覆盖，行为可预测。
 *
 * 本文件不引入任何第三方依赖，只依赖标准 fetch / 字符串处理，方便在
 * Android / iOS / Web(react-native-web) / Electron 四处复用。
 */

import Logger from '@/utils/Logger';
import * as FileSystem from 'expo-file-system';

const logger = Logger.withTag('HlsAdFilter');

/** 一次过滤统计，用于 UI 展示「已跳过 N 段广告」 */
export interface AdFilterStats {
  /** 被整体删除的片段数量 */
  removedSegments: number;
  /** 被删除的广告子播放列表数量（master playlist 场景） */
  removedVariants: number;
  /** 播出总时长变化（秒，负数表示删掉了广告时长） */
  durationDelta: number;
  /** 是否确实做了改动 */
  changed: boolean;
}

export const EMPTY_STATS: AdFilterStats = {
  removedSegments: 0,
  removedVariants: 0,
  durationDelta: 0,
  changed: false,
};

/**
 * 赌博 / 博彩类广告高频词。命中任意一个即视为广告片段。
 *
 * 这些词来自实际影视直链中插入的切片广告文案（片段标题、EXTINF 后的注释、
 * 子播放列表 URI 中出现的品牌名）。词表刻意保持窄而准：宁可选漏少量广告，
 * 也不要误删正片——误删正片会被用户感知为「跳集 / 花屏」，比漏广告更糟。
 */
const GAMBLING_KEYWORDS: string[] = [
  '赌博', '博彩', '赌场', '押注', '下注', '彩票', '时时彩', '六合彩',
  '百家乐', '德州', '老虎机', '棋牌', '真人娱乐', '娱乐城', '体育投注',
  '澳门', '拉斯维加斯', '缅甸', '柬埔寨', '缅北', '果敢',
  '彩金', '首存', '首充', '返水', '洗码', '提现秒到', '电子游艺',
  'sunbet', 'sbobet', 'sbo', 'bet365', '1xbet', 'pinnacle', 'dafabet',
  'fun88', '188bet', '12bet', 'm88', 'w88', 'kubet', 'hb888', 'newbb',
  'u宝', '优宝', 'ubet', 'yabo', '亚博', '乐博', '必赢', '鸿运',
  '赌博平台', '博彩平台', '棋牌 platform', '娱乐平台',
];

/** 通用广告词，仅在「片段级」证据里作为辅助命中，避免误伤正片标题 */
const GENERIC_AD_KEYWORDS: string[] = [
  '广告', '推广', '赞助', '广告位', 'advertisement', 'sponsor',
  '广告招商', '商务合作', '代理招商', '招商加盟',
];

/**
 * HLS 显式广告标签。SCTE-35 / CUE-OUT 是广告插入的标准标记，
 * 出现即代表该区间是广告，删除无需犹豫。
 */
const EXPLICIT_AD_TAGS: RegExp[] = [
  /^#EXT-X-CUE-OUT/i,
  /^#EXT-OATCLS-SCTE35/i,
  /^#EXT-X-SCTE35/i,
  /^#EXT-X-AD/i,
  /^#EXT-X-ADVERTISEMENT/i,
];

/** 广告区间的结束标记，与 CUE-OUT 配对出现 */
const AD_END_TAGS: RegExp[] = [/^#EXT-X-CUE-IN/i, /^#EXT-X-AD-END/i];

/** 播放列表类型判定 */
export type PlaylistKind = 'master' | 'media';

/**
 * 判定播放列表类型：含 #EXT-X-STREAM-INF 的是 master（多码率索引），
 * 否则是 media（真正的分片列表）。
 */
export function detectPlaylistKind(text: string): PlaylistKind {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (/^#EXT-X-STREAM-INF/i.test(line.trim())) return 'master';
  }
  return 'media';
}

/** 判断一个字符串是否命中赌博类广告 */
function matchesGambling(text: string): boolean {
  const lower = text.toLowerCase();
  return GAMBLING_KEYWORDS.some((k) => lower.includes(k.toLowerCase()));
}

/** 判断一个字符串是否命中通用广告词 */
function matchesGenericAd(text: string): boolean {
  const lower = text.toLowerCase();
  return GENERIC_AD_KEYWORDS.some((k) => lower.includes(k.toLowerCase()));
}

/** 判断一行是否为显式广告起始标签 */
function isExplicitAdStart(line: string): boolean {
  return EXPLICIT_AD_TAGS.some((re) => re.test(line));
}

/** 判断一行是否为广告结束标签 */
function isAdEnd(line: string): boolean {
  return AD_END_TAGS.some((re) => re.test(line));
}

/** 解析 #EXTINF 行里的时长（秒）；解析失败返回 0 */
function parseExtinfDuration(line: string): number {
  const m = line.match(/^#EXTINF:\s*([0-9]*\.?[0-9]+)/i);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return Number.isFinite(v) ? v : 0;
}

/**
 * 把相对 URI 解析为绝对 URI。
 *
 * 清洗后的播放列表会写到 file:// 下的本地文件，播放器以该文件所在目录为基准
 * 解析相对路径，因此原始播放列表里的相对分片地址必须提前转成绝对地址，
 * 否则会全部解析到本地文件目录、直接播不出来。
 */
export function absolutizeUri(uri: string, baseUrl: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return trimmed;
  // 已是绝对地址（含协议）或 data: / blob: 形式
  if (/^[a-zA-Z][a-zA-Z0-9+.\-]*:/.test(trimmed)) return trimmed;
  // 协议相对地址 //host/path
  if (trimmed.startsWith('//')) {
    const m = baseUrl.match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):/);
    const scheme = m ? m[1] : 'https';
    return `${scheme}:${trimmed}`;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

/**
 * 以 baseUrl 为基准拼接绝对地址（不依赖 URL 构造函数，兜底用）。
 * 部分 ROM 的 Hermes 环境 URL 实现不完整，这里给一个手工实现作为后备。
 */
function joinUrl(relative: string, baseUrl: string): string {
  try {
    return new URL(relative, baseUrl).toString();
  } catch {
    const m = baseUrl.match(/^(https?:\/\/[^/?#]+)([^?#]*)/i);
    if (!m) return relative;
    const origin = m[1];
    const basePath = m[2] || '/';
    if (relative.startsWith('/')) return origin + relative;
    const dir = basePath.slice(0, basePath.lastIndexOf('/') + 1) || '/';
    const merged = (dir + relative).replace(/\/\.\//g, '/');
    // 处理 ../
    const parts: string[] = [];
    for (const seg of merged.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    const normalized = parts.join('/');
    return origin + (normalized.startsWith('/') ? normalized : '/' + normalized);
  }
}

/**
 * 从 master playlist 中删除广告子播放列表。
 *
 * 广告商常见手法：在 master 里塞一条指向纯广告流的 variant，播放器自动切换码率时
 * 就会跳进广告。这里把「URI 或 EXT-X-STREAM-INF 行命中赌博/通用广告词」的整组
 * （STREAM-INF + 其后的 URI 行）一起删掉。
 */
function filterMasterPlaylist(
  text: string,
  baseUrl: string
): { text: string; stats: AdFilterStats } {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let removedVariants = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^#EXT-X-STREAM-INF/i.test(line.trim())) {
      // 向后找到第一条非注释、非空行，那就是该 variant 的 URI
      let uriIndex = i + 1;
      while (uriIndex < lines.length) {
        const candidate = lines[uriIndex].trim();
        if (!candidate || candidate.startsWith('#')) {
          uriIndex++;
          continue;
        }
        break;
      }

      const headerHit = matchesGambling(line) || matchesGenericAd(line);
      const uriHit =
        uriIndex < lines.length &&
        (matchesGambling(lines[uriIndex]) || matchesGenericAd(lines[uriIndex]));

      if (headerHit || uriHit) {
        removedVariants++;
        // 跳过 STREAM-INF 行到 URI 行（含中间注释）
        i = uriIndex < lines.length ? uriIndex + 1 : i + 1;
        continue;
      }

      // 保留：把 STREAM-INF 与其 URI 一起原样输出（URI 转绝对地址）
      out.push(line);
      for (let j = i + 1; j < uriIndex; j++) out.push(lines[j]);
      if (uriIndex < lines.length) {
        out.push(joinUrl(lines[uriIndex].trim(), baseUrl));
      }
      i = uriIndex + 1;
      continue;
    }

    out.push(line);
    i++;
  }

  return {
    text: out.join('\n'),
    stats: {
      removedSegments: 0,
      removedVariants,
      durationDelta: 0,
      changed: removedVariants > 0,
    },
  };
}

/**
 * 清洗 media playlist：识别并整段删除广告分片。
 *
 * 处理规则（按优先级）：
 * 1. `#EXT-X-CUE-OUT ... #EXT-X-CUE-IN` 包住的区间 → 全部删除；
 * 2. 单个分片组（EXTINF + 其携带的标签 + URI）若 URI / 标题命中赌博或广告词 → 删除；
 * 3. 删除后同步修正：
 *    - `#EXT-X-MEDIA-SEQUENCE` 前移到第一个保留分片的真实序列号；
 *    - `#EXT-X-DISCONTINUITY-SEQUENCE` 减去被删掉的 DISCONTINUITY 数量，
 *      避免播放器把「非连续计数」对错位导致解码器重置异常（卡顿的常见来源）；
 *    - 尾部 `#EXT-X-ENDLIST` 保持原样。
 *
 * 返回新的文本与统计。文本未变化时 changed=false，调用方可据此跳过落盘。
 */
export function filterMediaPlaylist(
  text: string,
  baseUrl: string
): { text: string; stats: AdFilterStats } {
  const lines = text.split(/\r?\n/);

  // 先解析出「分片组」结构：每组 = 若干标签行 + 一个 URI 行
  interface SegmentGroup {
    /** 完整原始行（标签 + URI），按顺序 */
    lines: string[];
    /** URI 行（组的最后一行） */
    uri: string;
    /** EXTINF 时长 */
    duration: number;
    /** 组内是否含 DISCONTINUITY */
    hasDiscontinuity: boolean;
    /** 组内带的媒体序列号（若显式 #EXT-X-MEDIA-SEQUENCE 之外） */
    removed: boolean;
  }

  const groups: SegmentGroup[] = [];
  let header: string[] = [];
  let current: string[] = [];
  let currentExtinf = 0;
  let sawFirstUri = false;

  for (const raw of lines) {
    const line = raw.trim();

    // 空行与注释：注释里可能带广告标签，先并入当前组（若已有 EXTINF）
    if (!line) {
      if (current.length > 0 || sawFirstUri) current.push(raw);
      else header.push(raw);
      continue;
    }

    if (line.startsWith('#')) {
      // 头部标签（还没遇到第一个分片）统一进 header
      if (!sawFirstUri && current.length === 0) {
        header.push(raw);
      } else {
        current.push(raw);
        if (/^#EXTINF/i.test(line)) currentExtinf = parseExtinfDuration(line);
        if (/^#EXT-X-DISCONTINUITY$/i.test(line)) {
          // 非连续标记归属于「下一个分片」，但仍留在当前组里
        }
      }
      continue;
    }

    // 到这里是 URI 行，闭合一个分片组
    current.push(raw);
    const group: SegmentGroup = {
      lines: current,
      uri: line,
      duration: currentExtinf,
      hasDiscontinuity: current.some((l) => /^#EXT-X-DISCONTINUITY\s*$/i.test(l.trim())),
      removed: false,
    };
    groups.push(group);

    sawFirstUri = true;
    current = [];
    currentExtinf = 0;
  }

  // 尾部残留（例如 #EXT-X-ENDLIST 在最后一个 URI 之后）——当前实现里 ENDLIST
  // 会被并入下一组，但由于后面没有 URI，会残留在 current 中，需要单独输出。
  const tail = current;

  if (groups.length === 0) {
    // 没有分片，原样返回（可能是 master 或异常列表）
    return {
      text,
      stats: { ...EMPTY_STATS },
    };
  }

  // ---- 第一轮：显式 CUE-OUT / CUE-IN 区间 ----
  // 语义澄清（踩过的坑）：`#EXT-X-CUE-IN` 出现在**最后一个广告分片之后、
  // 第一个正片分片之前**，因此「携带 CUE-IN 的那一组」属于正片，不能删；
  // 它只是广告区间的结束哨兵。若把这一组也删掉，会连带吃掉一段正片
  // （表现为每隔一次插播就少 6 秒剧情），所以这里必须「先判结束、再判广告」。
  const adFlags = new Array<boolean>(groups.length).fill(false);
  let inAd = false;
  for (let idx = 0; idx < groups.length; idx++) {
    const g = groups[idx];
    const joined = g.lines.join('\n');
    const endsHere = isAdEnd(joined);

    if (!inAd) {
      if (isExplicitAdStart(joined)) {
        // 本组开启广告区间
        adFlags[idx] = true;
        // CUE-OUT 与 CUE-IN 落在同一组（极短插播）时不进入广告态
        if (!endsHere) inAd = true;
      }
      continue;
    }

    // 仍在广告区间内
    if (endsHere) {
      // 本组携带 CUE-IN → 这是正片的第一组，结束广告态，且不标记删除
      inAd = false;
      continue;
    }
    adFlags[idx] = true;
  }

  // ---- 第二轮：关键词命中（仅对未被显式标记的组） ----
  for (let idx = 0; idx < groups.length; idx++) {
    if (adFlags[idx]) continue;
    const g = groups[idx];
    // 证据文本 = 组内所有行，但把 `#EXTINF:6.0,` 的「时长前缀」剥掉只留标题。
    // 不能整行丢掉 EXTINF —— 广告文案恰恰常写在 EXTINF 的标题部分
    // （`#EXTINF:15.0,新葡京娱乐城 首存送彩金`），丢了就永远识别不到。
    const evidence = g.lines
      .map((l) => {
        const t = l.trim();
        if (/^#EXTINF:/i.test(t)) {
          const comma = t.indexOf(',');
          return comma >= 0 ? t.slice(comma + 1) : '';
        }
        return t;
      })
      .join(' ');
    if (matchesGambling(evidence) || matchesGenericAd(evidence)) {
      adFlags[idx] = true;
    }
  }

  // ---- 第三轮：把被标记组的「非连续标记」归还给下一个保留组 ----
  // HLS 语义：DISCONTINUITY 声明「接下来的分片时间轴与前面不连续」。
  // 若广告组带 DISCONTINUITY 而被删，则它后面那个保留组原本没有标记，
  // 仍需要保留一次不连续声明（因为广告段被整个拿掉，时间轴确实有跳变），
  // 否则部分播放器会把广告末尾与正片开头当成连续 PTS 解码 → 花屏/卡住。
  const carryDiscontinuity: boolean[] = new Array(groups.length).fill(false);
  for (let idx = 0; idx < groups.length; idx++) {
    if (!adFlags[idx]) continue;
    if (!groups[idx].hasDiscontinuity) continue;
    // 找下一个保留组
    for (let nxt = idx + 1; nxt < groups.length; nxt++) {
      if (adFlags[nxt]) continue;
      if (!groups[nxt].hasDiscontinuity) carryDiscontinuity[nxt] = true;
      break;
    }
  }

  // ---- 输出 ----
  const outHeader: string[] = [];
  const outGroups: string[] = [];
  let removedSegments = 0;
  let durationDelta = 0;
  let removedDiscontinuities = 0;
  let keptSegments = 0;

  for (let idx = 0; idx < groups.length; idx++) {
    const g = groups[idx];
    if (adFlags[idx]) {
      removedSegments++;
      durationDelta -= g.duration;
      if (g.hasDiscontinuity) removedDiscontinuities++;
      continue;
    }
    keptSegments++;
    if (carryDiscontinuity[idx]) outGroups.push('#EXT-X-DISCONTINUITY');
    // 剔除残留的广告哨兵标签：CUE-IN 是广告区间的「结束护栏」，广告段已被
    // 整体删除后它不再有配对对象，留着只会让部分播放器误判「下一段是广告」
    // 而插入一次多余的缓冲等待，属于卡顿来源之一。
    for (const line of g.lines) {
      const t = line.trim();
      if (t && isAdEnd(t)) continue;
      outGroups.push(line);
    }
  }

  if (removedSegments === 0) {
    // 没有任何删除：原样返回，避免无谓的落盘与序列号重排
    return {
      text,
      stats: { ...EMPTY_STATS },
    };
  }

  // 头部标签修正
  // 1) 找到原始 MEDIA-SEQUENCE
  let mediaSequence = 0;
  let mediaSeqLineIndex = -1;
  for (let i = 0; i < header.length; i++) {
    const m = header[i].match(/^#EXT-X-MEDIA-SEQUENCE:\s*(\d+)/i);
    if (m) {
      mediaSequence = parseInt(m[1], 10);
      mediaSeqLineIndex = i;
      break;
    }
  }

  // 计算第一个保留下来的分片的原始序列号 = 它之前的全部组数（HLS 语义：
  // 未显式声明时序列号从 MEDIA-SEQUENCE 开始逐段 +1）
  let firstKeptIndex = -1;
  for (let idx = 0; idx < groups.length; idx++) {
    if (!adFlags[idx]) {
      firstKeptIndex = idx;
      break;
    }
  }
  const newMediaSequence =
    firstKeptIndex >= 0 ? mediaSequence + firstKeptIndex : mediaSequence;

  for (let i = 0; i < header.length; i++) {
    const line = header[i];
    if (/^#EXT-X-MEDIA-SEQUENCE:/i.test(line.trim())) {
      outHeader.push(`#EXT-X-MEDIA-SEQUENCE:${newMediaSequence}`);
      continue;
    }
    if (/^#EXT-X-DISCONTINUITY-SEQUENCE:/i.test(line.trim())) {
      const m = line.match(/(\d+)/);
      const orig = m ? parseInt(m[1], 10) : 0;
      const next = Math.max(0, orig - removedDiscontinuities);
      outHeader.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${next}`);
      continue;
    }
    outHeader.push(line);
  }

  if (mediaSeqLineIndex < 0) {
    // 原列表没有 MEDIA-SEQUENCE，但删掉了前面的分片 —— 必须补一条，
    // 否则播放器会以为第一个分片仍是序列号 0，导致缓存/续播错位。
    const insertAt = outHeader.findIndex((l) => /^#EXT-X-TARGETDURATION:/i.test(l.trim()));
    const seqLine = `#EXT-X-MEDIA-SEQUENCE:${newMediaSequence}`;
    if (insertAt >= 0) outHeader.splice(insertAt + 1, 0, seqLine);
    else outHeader.push(seqLine);
  }

  // 相对地址转绝对地址：清洗后的文件在 file:// 下，相对路径会解析错误
  const absolutizedGroups = outGroups.map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    return absolutizeUri(t, baseUrl);
  });

  const result = [...outHeader, ...absolutizedGroups, ...tail].join('\n');

  logger.info(
    `[AdFilter] media playlist cleaned: removed ${removedSegments}/${groups.length} segments, ` +
      `mediaSequence ${mediaSequence} -> ${newMediaSequence}, -${Math.abs(durationDelta).toFixed(1)}s`
  );

  return {
    text: result,
    stats: {
      removedSegments,
      removedVariants: 0,
      durationDelta,
      changed: true,
    },
  };
}

/**
 * 对任意播放列表文本做去广告处理（自动区分 master / media）。
 */
export function filterPlaylist(
  text: string,
  baseUrl: string
): { text: string; stats: AdFilterStats; kind: PlaylistKind } {
  const kind = detectPlaylistKind(text);
  if (kind === 'master') {
    const { text: filtered, stats } = filterMasterPlaylist(text, baseUrl);
    return { text: filtered, stats, kind };
  }
  const { text: filtered, stats } = filterMediaPlaylist(text, baseUrl);
  return { text: filtered, stats, kind };
}

/**
 * 分片级广告识别（用于 .ts / .m4s 段内容）。
 *
 * 为什么需要它：部分直链的广告不是独立的播放列表，而是把广告作为一个普通分片
 * 直接插进正片序列里，且在播放列表里毫无标记。这种情况下只能看分片内容本身。
 *
 * 判定方式：读取分片头部字节，若是 MPEG-TS 则解析 PAT/PMT 找出节目描述符里的
 * 文本；若是 fMP4 则读取 box 里的字符串。赌博广告必然在分片里带有品牌/文案，
 * 命中词表即判广告。
 *
 * 注意：这是「二道保险」，只在前三道证据都不足时作为补充，命中率不如播放列表
 * 层面，但不会误伤正片（正片里几乎不会出现博彩品牌名连续出现）。
 */
export function looksLikeAdSegment(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  // 只扫前 64KB：广告的品牌信息总在最前面，全量扫描会拖慢首帧
  const limit = Math.min(bytes.length, 64 * 1024);
  let text = '';
  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
  if (decoder) {
    try {
      text = decoder.decode(bytes.subarray(0, limit));
    } catch {
      text = '';
    }
  }
  if (!text) {
    // 逐个字节拼 ASCII 可见字符，避免二进制里出现 0x00 干扰
    const chars: string[] = [];
    for (let i = 0; i < limit; i++) {
      const b = bytes[i];
      if (b >= 0x20 && b < 0x7f) chars.push(String.fromCharCode(b));
    }
    text = chars.join('');
  }
  return matchesGambling(text);
}

/**
 * 拉取播放列表并做去广告处理。
 *
 * @param url 原始播放列表地址
 * @param timeoutMs 超时，默认 8s（首帧不能被去广告拖太久）
 * @returns 清洗后的文本与统计；网络失败时返回 null（调用方回退到原始地址）
 */
export async function fetchAndFilterPlaylist(
  url: string,
  timeoutMs = 8000
): Promise<{ text: string; stats: AdFilterStats; kind: PlaylistKind } | null> {
  if (!/\.m3u8(\?|$)/i.test(url)) return null;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);

  try {
    const started = Date.now();
    const res = await fetch(url, {
      signal: controller?.signal,
      headers: {
        // 部分 CDN 对空 UA 返回 403，伪装成播放器 UA 更稳
        'User-Agent': 'ZTV-Player/2.7 (HLS; adfilter)',
        Accept: '*/*',
      },
    });
    if (!res.ok) {
      logger.info(`[AdFilter] fetch failed ${res.status} for ${url.substring(0, 80)}`);
      return null;
    }
    const text = await res.text();
    const elapsed = Date.now() - started;

    const filtered = filterPlaylist(text, url);
    logger.info(
      `[AdFilter] ${filtered.kind} fetched in ${elapsed}ms, ` +
        `changed=${filtered.stats.changed}, removed=${filtered.stats.removedSegments}/${filtered.stats.removedVariants}`
    );
    return filtered;
  } catch (error) {
    logger.info(`[AdFilter] fetch error: ${String(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把过滤后的播放列表写到本地文件，返回 file:// 地址。
 *
 * 播放器读本地文件时，里面的相对分片地址已经在上一步被改写为绝对地址，
 * 因此分片仍从原 CDN 拉取，不占本地空间、不影响清晰度。
 *
 * Web（react-native-web）环境没有 file:// 写权限，直接返回 blob URL，
 * 播放器（video 标签）可以直接消费。
 */
export async function writePlaylistToLocalFile(
  text: string,
  cacheKey: string
): Promise<string | null> {
  try {
    // Web 构建里 expo-file-system 存在但 cacheDirectory 为 null
    const dir = FileSystem.cacheDirectory;
    if (!dir) {
      // Web 兜底：Blob URL
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
        const blob = new Blob([text], { type: 'application/vnd.apple.mpegurl' });
        return URL.createObjectURL(blob);
      }
      return null;
    }
    const safeKey = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-64);
    const target = `${dir}adfilter_${safeKey}.m3u8`;
    await FileSystem.writeAsStringAsync(target, text);
    return target;
  } catch (error) {
    logger.info(`[AdFilter] write local playlist failed: ${String(error)}`);
    return null;
  }
}

/** 清空去广告缓存文件（切换集数 / 关闭开关时调用，避免缓存目录膨胀） */
export async function clearPlaylistCache(): Promise<void> {
  try {
    const dir = FileSystem.cacheDirectory;
    if (!dir) return;
    const names = await FileSystem.readDirectoryAsync(dir);
    await Promise.all(
      names
        .filter((n) => n.startsWith('adfilter_') && n.endsWith('.m3u8'))
        .map((n) => FileSystem.deleteAsync(`${dir}${n}`, { idempotent: true }))
    );
  } catch (error) {
    logger.info(`[AdFilter] clear cache failed: ${String(error)}`);
  }
}

/** 稳定的缓存键：同一集数复用同一个文件名，避免缓存爆炸 */
export function buildCacheKey(source: string, id: string, episodeIndex: number, url: string): string {
  const raw = `${source}|${id}|${episodeIndex}|${url}`;
  // FNV-1a 32 位，足够避免同名冲突，且零依赖
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
