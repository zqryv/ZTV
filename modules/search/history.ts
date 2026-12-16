/**
 * 搜索历史（v2.8.1 · 对齐 LibreTV 交互）。
 *
 * 从界面里抽出来的原因：旧版把读写 AsyncStorage 直接写在组件里，
 * 于是「去重、截断、清空」这三条规则无法单测，也没法被其它入口复用
 * （例如将来语音搜索也要记历史）。
 *
 * 规则（与 LibreTV `useSearchHistory` 保持一致）：
 *  - 去重时**保留最新那次的位置**（把旧位置删掉再插到最前），
 *    否则用户重复搜同一个词会看到它停在原来的老位置；
 *  - 大小写不敏感去重（「庆余年」与「庆余年」同词，英文片名大小写混着打很常见）；
 *  - 上限 10 条（LibreTV `HISTORY_LIMIT = 10`），超出丢弃最旧的；
 *  - 下拉过滤：按当前输入做包含匹配，且当唯一匹配项与输入完全相同时不弹下拉
 *    —— 否则用户打完整个词按回车，下拉会挡住结果。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("SearchHistory");

export const HISTORY_KEY = "ztv_search_history";
export const HISTORY_LIMIT = 10;

/** 归一化比较用：去首尾空白 + 折叠大小写，仅用于判重，不用于展示 */
const dedupeKey = (term: string): string => term.trim().toLowerCase();

/**
 * 把新词并进历史。
 *
 * 纯函数，便于单测；不触碰存储。
 */
export const pushHistory = (history: string[], term: string): string[] => {
  const next = term.trim();
  if (!next) return history;
  const key = dedupeKey(next);
  // 先剔除同词（不论在哪一位），再插到最前
  const rest = history.filter((item) => dedupeKey(item) !== key);
  return [next, ...rest].slice(0, HISTORY_LIMIT);
};

/**
 * 删除单条历史（LibreTV 下拉每行右侧的删除按钮）。
 * 纯函数，便于单测；大小写不敏感匹配。
 */
export const removeHistory = (history: string[], term: string): string[] => {
  const key = dedupeKey(term);
  if (!key) return history;
  return history.filter((item) => dedupeKey(item) !== key);
};

/**
 * 按当前输入过滤历史，供输入框聚焦时的下拉使用。
 *
 * 输入为空时返回全部历史；非空时做不区分大小写的包含匹配，
 * 让用户打「qy」也能命中「庆余年」这类历史词。
 */
export const filterHistory = (history: string[], input: string): string[] => {
  const q = input.trim().toLowerCase();
  if (!q) return history;
  return history.filter((item) => item.toLowerCase().includes(q));
};

/**
 * 是否展示历史下拉（LibreTV 同款判定）：
 *  - 没有任何匹配 → 不展示；
 *  - 唯一匹配项就是用户当前输入的完整词 → 不展示（回车直接搜，不挡结果）。
 */
export const shouldShowHistoryDropdown = (matches: string[], input: string): boolean => {
  if (matches.length === 0) return false;
  const q = input.trim().toLowerCase();
  if (matches.length === 1 && matches[0].trim().toLowerCase() === q) return false;
  return true;
};

/** 读取历史。任何异常都降级为「没有历史」，不能因为读失败让搜索页白屏。 */
export const loadHistory = async (): Promise<string[]> => {
  try {
    const raw = await AsyncStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 过滤脏数据：非字符串 / 空串一律丢弃
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch (error) {
    logger.info("读取搜索历史失败:", error);
    return [];
  }
};

/** 保存历史。失败仅记录，不影响当前搜索流程。 */
export const saveHistory = async (history: string[]): Promise<void> => {
  try {
    await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (error) {
    logger.info("保存搜索历史失败:", error);
  }
};

/** 清空历史 */
export const clearHistory = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(HISTORY_KEY);
  } catch (error) {
    logger.info("清空搜索历史失败:", error);
  }
};
