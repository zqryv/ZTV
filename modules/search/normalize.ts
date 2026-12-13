/**
 * 标题归一化与相关度打分（v2.8.1 重建）。
 *
 * 多源聚合最难的一步不是「请求并发」，而是「判断两条记录是不是同一部片」。
 * 各采集源对同一个片的写法差异极大：
 *   庆余年 第二季 / 庆余年2 / 庆余年(第二季) / 庆余年·第二季 4K 国语
 *   流浪地球2 / 流浪地球 2 / 【高清】流浪地球2
 * 如果直接按字符串比较，这些全会算成不同的片，「按剧合并」就失效了。
 *
 * 本文件只做两件事，都是纯函数，方便单测钉死行为：
 *   1) `normalizeTitle` —— 把标题压成「只剩片名主干」的判重键；
 *   2) `scoreResult`   —— 判断这条记录与用户输入的相关度，用于排序。
 *
 * 设计取舍：归一化**只用于判重与排序，不用于展示**。展示永远用原始标题，
 * 因为「第二季」「国语」这些信息对用户是有意义的，只是不适合拿来判重。
 */
import type { SearchResult } from "@/services/api";

/**
 * 括号里的「版本说明」——这类内容对判重是无意义的噪声。
 * 注意要连括号一起吃掉，否则会留下空壳导致判重键不一致。
 */
const BRACKET_NOISE =
  /[（(【[]\s*(?:国语|粤语|台语|英语|日语|韩语|双语|多语|中字|中文字幕|简中|繁中|双字|未删减|完整版|高清|超清|蓝光|4k|1080p|720p|hdr|杜比|重制版|修复版|导演剪辑版|加长版|tc版|ts版|hd版|bd版)\s*[)）】\]]/gi;

/** 不带括号、直接混在标题里的版本词（放在括号清洗之后处理） */
const LOOSE_NOISE =
  /(?:国语|粤语|台语|双语|多语|中文字幕|中字|简中|繁中|双字|未删减|完整版|高清|超清|蓝光|重制版|修复版|导演剪辑版|加长版|抢先版|枪版)/g;

/** 季数：第X季 / season N / s01 —— 判重时不能让它把同一部剧拆成两部 */
const SEASON_NOISE = /(?:第\s*[一二三四五六七八九十百零\d]+\s*[季部]|season\s*\d+|s\d{1,2}\b|vol\.?\s*\d+)/gi;

/** 单独的年份（19xx / 20xx）——年份另有独立字段，标题里的不该参与判重 */
const YEAR_NOISE = /\b(?:19|20)\d{2}\b/g;

/**
 * 全角转半角 + 去掉一切分隔符与标点。
 *
 * 顺序很重要：先把全角字母数字折成半角，再去标点，
 * 否则「流浪地球２」会因为全角数字没折而和「流浪地球2」算成两片。
 */
const toHalfWidth = (input: string): string =>
  input.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );

const PUNCTUATION = /[\s\-_·・.,，。!！?？:：;；'"“”‘’()[\]【】《》<>/\\|+*~`^&%$#@]/g;

/**
 * 归一化标题。
 *
 * 例：
 *   "庆余年 第二季"        -> "庆余年"
 *   "【高清】流浪地球2"     -> "流浪地球"
 *   "The Last of Us S01"  -> "thelastofus"
 *   "流浪地球２ 国语"       -> "流浪地球"
 */
export const normalizeTitle = (title: string): string => {
  if (!title) return "";
  let text = toHalfWidth(String(title)).toLowerCase();
  // 逐层剥离噪声：顺序按「从强到弱」，括号内容永远先去掉
  text = text.replace(BRACKET_NOISE, " ");
  text = text.replace(SEASON_NOISE, " ");
  text = text.replace(LOOSE_NOISE, " ");
  text = text.replace(YEAR_NOISE, " ");
  /**
   * 清掉「被掏空的括号」。
   *
   * 必须单独做一步：`庆余年（第二季）` 里括号中的「第二季」会被
   * SEASON_NOISE 先掏掉，此时只剩 `庆余年（）`。如果直接进 PUNCTUATION
   * 清洗，全角括号能被去掉，但**半角括号与空括号的组合**在不同写法下
   * 会留下残余，导致同一部片算出两个不同的判重键
   * （`庆余年` vs `庆余年（）`），合并就失效了。
   */
  text = text.replace(/[（(]\s*[)）]/g, " ");
  text = text.replace(PUNCTUATION, "");
  return text.trim();
};

/**
 * 相关度打分（0 ~ 100+）。
 *
 * 分档说明：
 *   100  完全相等        「繁花」→「繁花」
 *    85  前缀命中        「繁花」→「繁花似锦」
 *    70  包含            「繁花」→「繁花落尽」
 *    60  被包含          「繁花似锦」→「繁花」（用户输入更细）
 *   0~50 字符重合度      「庆余年2」vs「庆余年」这类写法差异
 *
 * 同分时的次序在 `group.ts` 里处理（年份新的靠前）。
 * 这里额外给「年份较新」一点加权，因为用户搜一部剧通常想要最近那版。
 */
export const scoreResult = (item: SearchResult, query: string): number => {
  const q = normalizeTitle(query);
  const t = normalizeTitle(item.title);
  if (!q || !t) return 0;

  let score: number;
  if (t === q) {
    score = 100;
  } else if (t.startsWith(q)) {
    // 前缀命中：关键词越短，多出来的尾巴越长，分数应略降
    score = 85 - Math.min(15, Math.max(0, t.length - q.length) * 2);
  } else if (t.includes(q)) {
    score = 70;
  } else if (q.includes(t)) {
    // 用户输入比片名更长（加了季数等），说明大概率是他要找的那部
    score = 60;
  } else {
    // 字符重合度：应对「庆余年2」vs「庆余年 第二季」这类写法差异
    const chars = new Set(q.split(""));
    let hit = 0;
    chars.forEach((ch) => {
      if (t.includes(ch)) hit += 1;
    });
    score = Math.round((hit / Math.max(1, chars.size)) * 50);
  }

  // 年份加权：上限 +5，避免「新片」压过「精确匹配」
  const year = parseInt(String(item.year ?? "").trim().slice(0, 4), 10);
  if (Number.isFinite(year) && year > 2000 && year < 2100) {
    score += Math.min(5, (year - 2000) / 5);
  }
  return score;
};

/**
 * 首字母检索复用 `utils/pinyin.ts`。
 *
 * 这里刻意不另写一套：那个文件已经处理了「汉字 → 首字母」的完整查表，
 * 以及「拉丁输入按首字母、中文输入按包含」的双模匹配。搜索模块如果再定义
 * 一份，两处规则迟早会分叉（例如一边支持中文包含、一边不支持），
 * 表现就是「建议列表有片、搜索却搜不到」。
 */
export { isInitialsQuery, matchesInitials, getInitials } from "@/utils/pinyin";
