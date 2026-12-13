/**
 * 搜索历史测试。
 *
 * 核心是 `pushHistory` 的三条规则：去重（大小写不敏感）、
 * 重复词提到最前、超上限截断。这三条以前埋在组件里，无法单测。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { HISTORY_LIMIT, clearHistory, loadHistory, pushHistory, saveHistory } from "../history";

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}));

const storage = AsyncStorage as jest.Mocked<typeof AsyncStorage>;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("pushHistory", () => {
  it("新词插到最前", () => {
    expect(pushHistory([], "繁花")).toEqual(["繁花"]);
    expect(pushHistory(["繁花"], "庆余年")).toEqual(["庆余年", "繁花"]);
  });

  it("重复词提到最前，而不是留在原位", () => {
    expect(pushHistory(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
  });

  it("大小写不敏感去重", () => {
    expect(pushHistory(["The Last of Us"], "the last of us")).toEqual(["the last of us"]);
  });

  it("超出上限时丢弃最旧的", () => {
    const full = Array.from({ length: HISTORY_LIMIT }, (_, i) => `词${i}`);
    const next = pushHistory(full, "新词");
    expect(next).toHaveLength(HISTORY_LIMIT);
    expect(next[0]).toBe("新词");
    // 最旧的那个被挤掉
    expect(next).not.toContain(`词${HISTORY_LIMIT - 1}`);
  });

  it("空词不入历史", () => {
    expect(pushHistory(["繁花"], "   ")).toEqual(["繁花"]);
    expect(pushHistory(["繁花"], "")).toEqual(["繁花"]);
  });

  it("首尾空白被裁掉", () => {
    expect(pushHistory([], "  繁花  ")).toEqual(["繁花"]);
  });
});

describe("loadHistory", () => {
  it("正常读取", async () => {
    storage.getItem.mockResolvedValue(JSON.stringify(["繁花", "庆余年"]));
    await expect(loadHistory()).resolves.toEqual(["繁花", "庆余年"]);
  });

  it("没有历史时返回空数组", async () => {
    storage.getItem.mockResolvedValue(null);
    await expect(loadHistory()).resolves.toEqual([]);
  });

  it("脏数据（非数组）返回空数组而不是抛错", async () => {
    storage.getItem.mockResolvedValue(JSON.stringify({ oops: true }));
    await expect(loadHistory()).resolves.toEqual([]);
  });

  it("过滤掉非字符串与空串", async () => {
    storage.getItem.mockResolvedValue(JSON.stringify(["繁花", 123, "", null, "庆余年"]));
    await expect(loadHistory()).resolves.toEqual(["繁花", "庆余年"]);
  });

  it("读取失败降级为空数组", async () => {
    storage.getItem.mockRejectedValue(new Error("disk gone"));
    await expect(loadHistory()).resolves.toEqual([]);
  });

  it("JSON 解析失败降级为空数组", async () => {
    storage.getItem.mockResolvedValue("{not json");
    await expect(loadHistory()).resolves.toEqual([]);
  });
});

describe("saveHistory / clearHistory", () => {
  it("保存时序列化写入", async () => {
    await saveHistory(["繁花"]);
    expect(storage.setItem).toHaveBeenCalledWith("ztv_search_history", JSON.stringify(["繁花"]));
  });

  it("保存失败不抛错（不影响搜索流程）", async () => {
    storage.setItem.mockRejectedValue(new Error("quota"));
    await expect(saveHistory(["繁花"])).resolves.toBeUndefined();
  });

  it("清空时删除键", async () => {
    await clearHistory();
    expect(storage.removeItem).toHaveBeenCalledWith("ztv_search_history");
  });

  it("清空失败不抛错", async () => {
    storage.removeItem.mockRejectedValue(new Error("no"));
    await expect(clearHistory()).resolves.toBeUndefined();
  });
});
