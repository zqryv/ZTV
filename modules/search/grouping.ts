/**
 * 搜索结果分组层（v2.8.1 搜索重写）。
 *
 * 为什么需要这一层：多源聚合之后，同一部剧会在十几个源里各出现一次。
 * 旧搜索页把结果**平铺**展示，用户看到的是「同一张海报刷屏十几遍」，
 * 真正想看的那部反而被挤到第二屏——这是聚合搜索最容易踩的体验坑。
 *
 * 本层把「同一部片」合并为一个剧集（TitleGroup），并保留每个源的条目：
 *  - 界面上一部片只出一张卡，卡角标「N 源」；
 *  - 点进详情页后，detail 会重新拉全部源，用户在那里换源播放；
 *  - 分组后同一部片只有一条，排序与去重都变得有意义。
 *
 * 分组键的选取是这里唯一的难点，见 `groupKey()` 的注释。
 */

import type { SearchResult } from "@/services/api";

/** 一部片（可能来自多个源） */
export interface TitleGroup {
  /** 稳定 key，用于列表 key 与动画 */
  key: string;
  /** 展示用标题：取相关度最高那条的原标题 */
  title: string;
  /** 去重后的年份，用于「2023」角标 */
  year: string;
  /** 海报：优先取有图的那条 */
  poster: string;
  /** 分类 / 类型 */
  className?: string;
  /** 简介（取最长的一条） */
  desc?: string;
  /** 该片在多少个源出现过 */
  sourceCount: number;
  /** 各源条目，按「源名 + id」稳定排序 */
  items: SearchResult[];
  /** 主条目：界面点击时用它进详情（源可用性最好的那条） */
  primary: SearchResult;
  /** 相关度得分，仅用于排序 */
  score: number;
}

/**
 * 标题归一化：去掉空白、常见标点、季数后缀与「国语 / 粤语」等版本词。
 *
 * 之所以要抹掉版本词：同一部剧常有「某某 (国语)」「某某 粤语版」两条，
 * 对用户是同一部片；不去掉就会被拆成两张卡。
 */
export const normalizeForGrouping = (title: string): string =>
  String(title ?? "")
    .toLowerCase()
    // 全角转半角括号后再删
    .replace(/[（(]\s*(国语|粤语|台语|英语|日语|韩语|双语|中字|中文字幕|未删减|完整版|高清|超清|蓝光)\s*[)）]/g, "")
    .replace(/(国语|粤语|台语|双语|中字|中文字幕|未删减|完整版|高清|超清|蓝光|重制版|修复版)/g, "")
    // 季数 / 第 N 季 / Season N / S01
    .replace(/(第\s*[一二三四五六七八九十百\d]+\s*季|season\s*\d+|s\d{1,2})/g, "")
    // 年份后缀，如「某某 2023」
    .replace(/\b(19|20)\d{2}\b/g, "")
    // 常见标点与分隔符
    .replace(/[\s\-_·・.,，。!！?？:：;；'"“”‘’()[\]【】《》<>/\\|+*~`^&%$#@]/g, "");

/**
 * 分组键。
 *
 * 只用「归一化标题」是错的：「犯罪现场」这类同名不同剧会被错误合并。
 * 因此键里带上年份——但年份缺失时不能退化成「空字符串」，
 * 否则所有缺年份的同名片都会被并成一张。
 * 折中方案：有年份 → `标题|年份`；无年份 → `标题|-`，
 * 并且**只在两边都缺年份时才允许合并**（见 mergeGroups 的 compat 判断）。
 */
export const groupKey = (item: SearchResult): string => {
  const title = normalizeForGrouping(item.title);
  const year = String(item.year ?? "").trim();
  return `${title}|${year || "-"}`;
};

/** 简单相关度：与搜索词越接近分越高；用于选择主条目与排序 */
export const relevance = (item: SearchResult, query: string): number => {
  const q = normalizeForGrouping(query);
  const t = normalizeForGrouping(item.title);
  if (!q || !t) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (t.includes(q)) return 65;
  if (q.includes(t)) return 60;
  // 字符覆盖率：应对「庆余年2」vs「庆余年 第二季」
  const chars = new Set(q.split(""));
  let hit = 0;
  chars.forEach((ch) => {
    if (t.includes(ch)) hit += 1;
  });
  return Math.round((hit / Math.max(1, chars.size)) * 50);
};

/** 年份加成：同分时新片优先，最多 +5 */
const yearBoost = (year: string): number => {
  const y = parseInt(String(year ?? ""), 10);
  if (!Number.isFinite(y) || y < 2000) return 0;
  return Math.min(5, (y - 2000) / 5);
};

/**
 * 合并同名片。
 *
 * 合并规则：归一化标题相同，且（年份相同 或 任一方缺年份）。
 * 「任一方缺年份」是刻意放宽——很多源不回年份，若严格要求相等，
 * 同一部片会裂成两张卡，用户又回到刷屏的状态。
 */
const canMerge = (a: TitleGroup, b: TitleGroup): boolean => {
  if (normalizeForGrouping(a.title) !== normalizeForGrouping(b.title)) return false;
  if (!a.year || !b.year) return true;
  return a.year === b.year;
};

/** 从一堆条目里挑「最适合当主条目」的那条：有海报、源名非空的优先 */
const pickPrimary = (items: SearchResult[]): SearchResult => {
  const scored = items.map((item, index) => {
    let score = 0;
    if (item.poster) score += 10;
    if (item.source_name) score += 3;
    // 条目顺序本身就是相关度顺序，前面的略优
    score -= index * 0.1;
    return { item, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].item;
};

/**
 * 把扁平结果聚合成剧集列表。
 *
 * @param items  原始结果（已跨源）
 * @param query  当前搜索词，用于相关度打分
 */
export const groupResults = (items: SearchResult[], query: string): TitleGroup[] => {
  if (!items || items.length === 0) return [];

  // 1) 先按 标题+年份 粗分
  const buckets = new Map<string, SearchResult[]>();
  items.forEach((item) => {
    const key = groupKey(item);
    const list = buckets.get(key);
    if (list) list.push(item);
    else buckets.set(key, [item]);
  });

  // 2) 同一部片但一边缺年份的情况，会在步骤 1 落到不同 bucket，这里再并一次
  const groups: TitleGroup[] = [];
  buckets.forEach((list, key) => {
    const primary = pickPrimary(list);
    const group: TitleGroup = {
      key,
      title: primary.title,
      year: String(primary.year ?? "").trim(),
      poster: list.find((item) => !!item.poster)?.poster ?? "",
      className: primary.class ?? primary.type_name,
      desc: list.reduce((longest, item) => ((item.desc?.length ?? 0) > (longest?.length ?? 0) ? item.desc : longest), "" as string | undefined),
      sourceCount: new Set(list.map((item) => item.source)).size,
      items: [...list].sort((a, b) =>
        `${a.source_name ?? a.source}`.localeCompare(`${b.source_name ?? b.source}`, "zh-Hans-CN"),
      ),
      primary,
      score: relevance(primary, query) + yearBoost(primary.year),
    };

    // 尝试并入已有同名片（处理「一边有年份一边没有」）
    const target = groups.find((existing) => canMerge(existing, group));
    if (target && target.key !== group.key) {
      const merged = [...target.items, ...group.items];
      const mergedPrimary = pickPrimary(merged);
      target.items = merged;
      target.sourceCount = new Set(merged.map((item) => item.source)).size;
      target.primary = mergedPrimary;
      target.poster = merged.find((item) => !!item.poster)?.poster ?? "";
      target.year = target.year || group.year;
      target.score = Math.max(target.score, group.score);
      return;
    }
    groups.push(group);
  });

  // 3) 排序：相关度 → 源数（多源说明这部剧热度高、可换源多）→ 年份
  groups.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount;
    const ay = parseInt(a.year || "0", 10) || 0;
    const by = parseInt(b.year || "0", 10) || 0;
    if (by !== ay) return by - ay;
    return a.title.localeCompare(b.title, "zh-Hans-CN");
  });

  return groups;
};

/** 统计：供界面显示「N 部剧 · M 个源」 */
export const summarizeGroups = (groups: TitleGroup[]): { titles: number; sources: number; entries: number } => {
  const sources = new Set<string>();
  let entries = 0;
  groups.forEach((group) => {
    entries += group.items.length;
    group.items.forEach((item) => sources.add(item.source));
  });
  return { titles: groups.length, sources: sources.size, entries };
};
