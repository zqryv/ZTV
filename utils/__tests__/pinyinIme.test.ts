/**
 * 屏幕键盘中文输入引擎回归测试（v2.7.1）。
 *
 * 背景：v2.6.0 删除了自绘屏幕键盘与拼音引擎，改成「完全依赖原生输入法」。
 * 但电视 / 投影仪遥控器既没有硬件键盘、系统输入法也常常调不出来，
 * 结果搜索框彻底输不进字。这里把引擎的核心语义钉死，防止再被误删。
 *
 * 纯函数实现，不依赖 react-native，可直接在 Node / Jest 里跑。
 */
import {
  EMPTY_IME,
  pushLetter,
  backspaceIme,
  deleteLastCodePoint,
  selectCandidate,
  commitComposition,
  clearIme,
  getCandidates,
  lexiconStats,
} from "@/utils/pinyinIme";

describe("拼音输入引擎", () => {
  it("字母进入组合串，不直接写进输入框", () => {
    const s1 = pushLetter(EMPTY_IME, "q", true);
    expect(s1.composing).toBe("q");
    expect(s1.candidates.length).toBeGreaterThan(0);
  });

  it("全拼能召回词组候选（qing → 庆余年 / 清 等）", () => {
    const candidates = getCandidates("qing");
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.some((c) => c.startsWith("庆"))).toBe(true);
  });

  it("首字母能直达片名（QYN → 庆余年）", () => {
    const candidates = getCandidates("qyn");
    expect(candidates).toContain("庆余年");
  });

  it("选中候选后组合串清空，并给出要上屏的中文", () => {
    const state = pushLetter(EMPTY_IME, "q", true);
    const { state: next, text } = selectCandidate(state, 0);
    expect(text).toBe(state.candidates[0]);
    expect(next).toEqual(EMPTY_IME);
  });

  it("删除键先退拼音串，组合串为空才要求删正文", () => {
    const state = { composing: "qi", candidates: getCandidates("qi") };
    const r1 = backspaceIme(state);
    expect(r1.state.composing).toBe("q");
    expect(r1.removeText).toBe(false);

    const r2 = backspaceIme({ composing: "q", candidates: [] });
    expect(r2.state.composing).toBe("");
    expect(r2.removeText).toBe(false);

    const r3 = backspaceIme(EMPTY_IME);
    expect(r3.removeText).toBe(true);
  });

  it("删除正文按码点处理，中文与 emoji 不会切出半个字符", () => {
    expect(deleteLastCodePoint("庆余年")).toBe("庆余");
    expect(deleteLastCodePoint("abc")).toBe("ab");
    expect(deleteLastCodePoint("庆a")).toBe("庆");
  });

  it("提交英文：把拼音串原样大写上屏，不改写正文", () => {
    const state = { composing: "qing", candidates: [] };
    const { state: next, text } = commitComposition(state);
    expect(text).toBe("QING");
    expect(next).toEqual(EMPTY_IME);
  });

  it("关闭中文模式后字母直接返回空组合（由调用方拼进正文）", () => {
    const s = pushLetter(EMPTY_IME, "a", false);
    expect(s).toEqual(EMPTY_IME);
  });

  it("clearIme 复位为初始状态", () => {
    expect(clearIme()).toEqual(EMPTY_IME);
  });

  it("词库非空（防止再次被清空导致「只能敲字母、选不出中文」）", () => {
    const stats = lexiconStats();
    expect(stats.words).toBeGreaterThan(30);
    expect(stats.syllables).toBeGreaterThan(100);
  });

  it("非字母字符不会污染组合串", () => {
    expect(pushLetter(EMPTY_IME, "1", true).composing).toBe("1");
    expect(pushLetter(EMPTY_IME, "!", true).composing).toBe("");
    expect(pushLetter(EMPTY_IME, "中", true).composing).toBe("");
  });

  it("候选数量受 limit 限制，避免撑爆候选栏", () => {
    expect(getCandidates("qing", 3).length).toBeLessThanOrEqual(3);
  });
});
