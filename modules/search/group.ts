/**
 * 按剧合并（v2.8.1 重建）。
 *
 * 解决的问题：十几个采集源各返回同一部片，旧界面把每条都渲染成一张卡，
 * 用户看到一整屏重复海报，真正想看的那部被挤到第二屏之外。
 *
 * 做法：把「一个源一条」的扁平结果折叠成「一部片一组」。
 *
 * 合并规则（顺序执行，先严后宽）：
 *   1) 归一化标题完全相同，且年份相同或任一缺失 → 同一组；
 *   2) 归一化标题相同但年份明确不同 → 拆成两组
 *      （「流浪地球 2019」和「流浪地球 2027」是两部片，不能合）；
 *   3) 归一化标题不同 → 永不合并（宁可多一张卡，也不能把两部不同的片合错）。
 *
 * 为什么不用模糊相似度做合并：一旦把「庆余年」和「庆余年2」合到一组，
 * 用户点进去会随机进到错的那一部，比重复更糟。宁可保守。
 *
 * 展示顺序：组内按相关度降序，组间按「组内最高分」降序；
 * 同分时年份新的靠前 —— 用户搜一部剧通常想要最近那版。
 */
import type { SearchResult } from "@/services/api";
import type { TitleGroup } from "./types";
import { normalizeTitle, scoreResult } from "./normalize";

/** 从条目里取年份字符串（后端字段可能是 "2024" / "2024-01-01" / 2024 / 空） */
const readYear = (item: SearchResult): string => {
  const raw = String(item.year ?? "").trim();
  const matched = raw.match(/(?:19|20)\d{2}/);
  return matched ? matched[0] : "";
};

/** 从条目里取分类（电影 / 剧集 / 综艺…），兼容多个字段名 */
const readClassName = (item: SearchResult): string => {
  const anyItem = item as unknown as Record<string, unknown>;
  const raw = anyItem.class_name ?? anyItem.className ?? anyItem.type_name ?? anyItem.type;
  return typeof raw === "string" ? raw.trim() : "";
};

/**
 * 合并键：归一化标题 + 年份。
 *
 * 年份缺失时用 "-" 占位，使这些条目落在同一个候选桶里，
 * 之后再按「年份明确不同才拆」的规则处理。
 */
export const groupKeyOf = (item: SearchResult): string =>
  `${normalizeTitle(item.title)}|${readYear(item) || "-"}`;

/**
 * 组内排序：相关度高的靠前；同分时**优先更干净的标题**。
 *
 * 为什么要比标题长度：`庆余年` 与 `庆余年 国语` 归一化后同分（都是 100），
 * 若只按原顺序，主条目可能落在带噪声的那条上，卡片标题就会显示
 * 「庆余年 国语」——用户看到的是源站的冗余标注，而不是片名本身。
 * 归一化后长度相同，所以短标题 = 噪声更少 = 更适合当展示标题。
 */
const compareWithinGroup = (a: SearchResult, b: SearchResult, query: string): number => {
  const diff = scoreResult(b, query) - scoreResult(a, query);
  if (diff !== 0) return diff;
  // 同分：原始标题更短的优先（噪声更少）
  const lenDiff = String(a.title ?? "").trim().length - String(b.title ?? "").trim().length;
  if (lenDiff !== 0) return lenDiff;
  return compareYearDesc(a, b);
};

const compareYearDesc = (a: SearchResult, b: SearchResult): number => {
  const ay = parseInt(readYear(a), 10) || 0;
  const by = parseInt(readYear(b), 10) || 0;
  return by - ay;
};

/** 组间排序：最高分降序 → 年份降序 → 标题升序（保证结果稳定可复现） */
const compareGroups = (a: TitleGroup, b: TitleGroup): number => {
  if (b.score !== a.score) return b.score - a.score;
  const ay = parseInt(a.year || "0", 10) || 0;
  const by = parseInt(b.year || "0", 10) || 0;
  if (by !== ay) return by - ay;
  return a.normalized.localeCompare(b.normalized, "zh-Hans-CN");
};

/**
 * 判断两组能否合并。
 *
 * 只在「归一化标题相同」的前提下才谈年份：
 *  - 一边缺年份（"-"）→ 合并（缺年份的条目大概率就是同一部，只是源没填）；
 *  - 两边都有年份且相同 → 合并；
 *  - 两边都有年份且不同 → 不合并。
 */
const canMerge = (existingYear: string, incomingYear: string): boolean => {
  if (!existingYear || !incomingYear) return true;
  return existingYear === incomingYear;
};

/**
 * 主入口：扁平结果 → 合并分组。
 *
 * @param items 各源返回的原始条目（可含重复）
 * @param query 用户输入，用于打分与排序
 */
export const groupResults = (items: SearchResult[], query = ""): TitleGroup[] => {
  if (!Array.isArray(items) || items.length === 0) return [];

  /** 归一化标题 → 该标题下的若干组（因为同年份可能有多组） */
  const byTitle = new Map<string, TitleGroup[]>();

  for (const item of items) {
    if (!item || !item.title) continue;
    const normalized = normalizeTitle(item.title);
    if (!normalized) continue;

    const year = readYear(item);
    const candidates = byTitle.get(normalized);

    // 找同标题下「年份可兼容」的那一组
    const target = candidates?.find((group) => canMerge(group.year, year));

    if (target) {
      // 同一源的同一条记录只保留一次（后端偶尔会在分页里重复返回）
      const duplicated = target.items.some(
        (existing) => existing.source === item.source && String(existing.id) === String(item.id),
      );
      if (duplicated) continue;
      target.items.push(item);
      // 年份：哪条有就用哪条，避免组里一直缺年份
      if (!target.year && year) target.year = year;
      if (!target.poster && item.poster) target.poster = item.poster;
      if (!target.className) target.className = readClassName(item);
      continue;
    }

    // 新建一组
    const group: TitleGroup = {
      key: "",
      title: item.title,
      normalized,
      year,
      className: readClassName(item),
      poster: item.poster || "",
      items: [item],
      sourceCount: 0,
      score: 0,
      primary: item,
    };
    if (candidates) candidates.push(group);
    else byTitle.set(normalized, [group]);
  }

  const groups: TitleGroup[] = [];
  byTitle.forEach((candidates) => {
    for (const group of candidates) {
      // 组内排序：相关度最高的当主条目
      group.items.sort((a, b) => compareWithinGroup(a, b, query));
      group.primary = group.items[0];
      // 源数量 = 不同 source 的数量（不是条目数）
      group.sourceCount = new Set(group.items.map((it) => it.source)).size;
      // 组分数取最高分，保证「精确匹配」的片整体靠前
      group.score = group.items.reduce((max, it) => Math.max(max, scoreResult(it, query)), 0);
      // 展示标题用主条目的原始标题（保留「第二季」等有用信息）
      group.title = group.primary.title;
      if (!group.poster && group.primary.poster) group.poster = group.primary.poster;
      if (!group.year) group.year = readYear(group.primary);
      if (!group.className) group.className = readClassName(group.primary);
      // key 必须稳定且唯一：同标题不同年份要对得上，缺失年份也要能区分
      group.key = `${group.normalized}|${group.year || "-"}`;
      groups.push(group);
    }
  });

  groups.sort(compareGroups);
  return groups;
};

/** 汇总信息，用于结果区顶部一句话讲清「搜到什么规模」 */
export const summarizeGroups = (
  groups: TitleGroup[],
): { titles: number; sources: number; entries: number } => {
  const sourceSet = new Set<string>();
  let entries = 0;
  for (const group of groups) {
    entries += group.items.length;
    for (const item of group.items) sourceSet.add(item.source);
  }
  return { titles: groups.length, sources: sourceSet.size, entries };
};

/**
 * 把「重试失败源」新拿到的条目并进已有分组。
 *
 * 单独抽出来的原因：重试返回的是一批扁平条目，而界面上已经是分组状态。
 * 如果直接 `groupResults([...旧条目, ...新条目])` 也能work，但会重新计算
 * 全部打分开销；这里只做增量合并，保持分数与顺序不变。
 */
export const mergeIntoGroups = (
  groups: TitleGroup[],
  incoming: SearchResult[],
  query = "",
): TitleGroup[] => {
  if (!Array.isArray(incoming) || incoming.length === 0) return groups;
  // 摊平后重新分组最稳妥：新条目可能带来全新的片，也可能补进已有片的新源。
  // 分组是纯函数且条目量级很小（几十到几百），重算开销可以忽略。
  const flat = [...groups.flatMap((group) => group.items), ...incoming];
  return groupResults(flat, query);
};
