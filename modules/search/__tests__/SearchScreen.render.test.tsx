/**
 * 搜索界面渲染测试（SEARCH-UI-R5）。
 *
 * 守住几条会让页面直接失效的路径：
 *  1) 首屏能渲染（探索面板 / 榜单在，不要求先输入）；
 *  2) 输入框可编辑、可聚焦、可清空，清空后回到初始态并可再次输入；
 *  3) 搜索同时匹配影视与歌曲：影视按剧合并、多源可展开，歌曲可点击跳转播放；
 *  4) 点卡片语义正确：单源进详情、多源先展开；
 *  5) 失败 / 空结果 / 加载中三种态各有对应的界面；
 *  6) 远程输入回填能写入关键词并触发搜索。
 *
 * 沿用项目既有约定：`react-test-renderer` 真实渲染，不引入额外的测试库依赖。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";

// 真实渲染整页组件树在并行跑全量测试时较慢，放宽单测超时避免 CI 偶发超时
jest.setTimeout(30000);

// ── 存储：services/api 会间接引用，必须从一开始就 mock 掉原生模块 ──────────
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));

// ── 导航外壳 ──────────────────────────────────────────────────────────────
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Link: ({ children }: any) => children,
  usePathname: () => "/search",
  useSegments: () => [],
}));

// ── 响应式布局：固定为大屏，避免各平台真实测量与 Dimensions 订阅 ──────────
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({
    deviceType: "tv",
    deviceForm: "tv",
    foldState: "single",
    spacing: 16,
    isHarmonyOS: false,
    screenWidth: 1920,
    screenHeight: 1080,
  }),
}));

jest.mock("@/utils/DesignTokens", () => ({
  useCompactLayout: () => ({
    deviceType: "tv",
    isWide: true,
    isTVLike: true,
    isLargeScreen: true,
    width: 1920,
    height: 1080,
    contentWidth: 1720,
    contentHeight: 900,
    resolutionScale: 1,
    leftRatio: 0.38,
    leftWidth: 560,
    gap: 12,
    gapSm: 8,
    radius: 12,
    radiusSm: 8,
    headerHeight: 72,
    pageTitle: 26,
    sectionTitle: 20,
    body: 16,
    caption: 13,
    cardPadding: 12,
    coverSize: 120,
    playButton: 40,
    roundControl: 36,
    keyHeight: 44,
    columns: 4,
    minTouchTarget: 44,
    focusBorderWidth: 3,
    columnScroll: true,
    showRemoteHint: false,
  }),
}));

// ── 动画 hook：真实实现走 Animated.spring + 原生 driver，测试环境不可用 ────
jest.mock("@/hooks/useAnimation", () => ({
  useButtonAnimation: () => ({ transform: [{ scale: 1 }] }),
  useScale: () => ({ animatedStyle: {} }),
  useFade: () => ({ animatedStyle: {}, fadeIn: jest.fn(), fadeOut: jest.fn() }),
}));

// ── TV 遥控器事件：测试环境没有原生 TVEventHandler，其卸载会访问 undefined ──
jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: jest.fn(),
  default: jest.fn(),
}));

// ── 网络与远程控制：避免真实 socket ───────────────────────────────────────
jest.mock("react-native-tcp-socket", () => ({
  createServer: jest.fn(() => ({ listen: jest.fn(), close: jest.fn() })),
}));
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
  fetch: jest.fn(() => Promise.resolve({ isConnected: true })),
}));
jest.mock("@/services/remoteControlService", () => ({
  startRemoteControlServer: jest.fn(),
  stopRemoteControlServer: jest.fn(),
}));

// ── 数据层：可预测的假数据，专注界面行为 ──────────────────────────────────
const mockSearchAllSources = jest.fn();
const mockRetryFailedSources = jest.fn();
const mockSearchSongHits = jest.fn();

jest.mock("../aggregator", () => ({
  searchAllSources: (...args: unknown[]) => mockSearchAllSources(...args),
  retryFailedSources: (...args: unknown[]) => mockRetryFailedSources(...args),
}));

jest.mock("../songs", () => ({
  searchSongHits: (...args: unknown[]) => mockSearchSongHits(...args),
}));

jest.mock("../history", () => ({
  loadHistory: jest.fn(() => Promise.resolve(["庆余年", "繁花"])),
  saveHistory: jest.fn(() => Promise.resolve()),
  clearHistory: jest.fn(() => Promise.resolve()),
  pushHistory: (prev: string[], term: string) => {
    const key = term.trim().toLowerCase();
    return [term, ...prev.filter((item) => item.toLowerCase() !== key)].slice(0, 10);
  },
  removeHistory: (prev: string[], term: string) =>
    prev.filter((item) => item.toLowerCase() !== term.trim().toLowerCase()),
  filterHistory: (prev: string[], input: string) => {
    const q = input.trim().toLowerCase();
    return q ? prev.filter((item) => item.toLowerCase().includes(q)) : prev;
  },
  shouldShowHistoryDropdown: (matches: string[], input: string) =>
    matches.length > 0 &&
    !(matches.length === 1 && matches[0].trim().toLowerCase() === input.trim().toLowerCase()),
  HISTORY_KEY: "ztv_search_history",
  HISTORY_LIMIT: 10,
}));

// ── store ────────────────────────────────────────────────────────────────
const mockRemoteState = {
  showModal: jest.fn(),
  lastMessage: null as string | null,
  targetPage: null as string | null,
  clearMessage: jest.fn(),
};
jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => mockRemoteState,
}));
jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({ remoteInputEnabled: true }),
}));

// ── 构建指纹：页头版本徽章自证「装到的是新版」 ────────────────────────────
jest.mock("@/constants/BuildInfo", () => ({
  LOCAL_BUILD_INFO: { buildId: "56c5c8447c724578", version: "2.8.1", builtAt: "" },
  getLocalBuildId: () => "56c5c8447c724578",
}));

// 必须在 mock 之后引入
// eslint-disable-next-line import/first
import SearchScreen from "../SearchScreen";

/** 造一条影视搜索结果 */
const hit = (over: Record<string, unknown> = {}) => ({
  id: "1",
  title: "庆余年",
  poster: "",
  source: "src-a",
  source_name: "源A",
  year: "2019",
  ...over,
});

/** 造一个影视合并分组 */
const group = (over: Record<string, unknown> = {}) => ({
  key: "庆余年|2019",
  title: "庆余年",
  normalized: "庆余年",
  year: "2019",
  className: "剧集",
  poster: "",
  items: [hit()],
  sourceCount: 1,
  score: 100,
  primary: hit(),
  ...over,
});

/** 造一首歌曲结果 */
const song = (over: Record<string, unknown> = {}) => ({
  id: "netease-1",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  url: "",
  accent: "#00E6A8",
  source: "网易云",
  provider: "netease",
  providerId: "1",
  ...over,
});

/**
 * 渲染树 -> 扁平节点列表（迭代实现，避免深层组件树递归爆栈）。
 */
const flatten = (root: any): any[] => {
  const out: any[] = [];
  const stack: any[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node == null) continue;
    if (typeof node === "string" || typeof node === "number") {
      out.push(node);
      continue;
    }
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) stack.push(node[i]);
      continue;
    }
    out.push(node);
    const children = node.children;
    if (Array.isArray(children)) {
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
  }
  return out;
};

/** 渲染树 -> 全部文本 */
const textOf = (tree: renderer.ReactTestRenderer): string =>
  flatten(tree.toJSON())
    .filter((node) => typeof node === "string")
    .join(" ");

/** 在 React 元素树层面按 predicate 找节点 */
const findAllByPredicate = (tree: renderer.ReactTestRenderer, predicate: (node: any) => boolean) =>
  tree.root.findAll((node) => {
    try {
      return predicate(node);
    } catch {
      return false;
    }
  }, { deep: true });

/** 取某个测试实例子树里的全部文本 */
const instanceText = (node: any): string => {
  const texts: string[] = [];
  const walk = (n: any) => {
    if (!n) return;
    if (typeof n === "string") {
      texts.push(n);
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (n.children) n.children.forEach(walk);
  };
  walk(node);
  return texts.join(" ");
};

/** 找「带 onPress 且子树里包含指定文本」最深的一个节点 */
const findClickableByText = (tree: renderer.ReactTestRenderer, text: string): any => {
  const candidates = findAllByPredicate(
    tree,
    (node: any) => typeof node?.props?.onPress === "function" && instanceText(node).includes(text),
  );
  return candidates.length > 0 ? candidates[candidates.length - 1] : undefined;
};

/** 按无障碍标签找（React 元素树层面） */
const findByLabel = (tree: renderer.ReactTestRenderer, label: string): any => {
  const hits = findAllByPredicate(
    tree,
    (node: any) => node?.props?.accessibilityLabel === label,
  );
  return hits.length > 0 ? hits[0] : undefined;
};

const providers = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width: 1920, height: 1080 },
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
    }}
  >
    {children}
  </SafeAreaProvider>
);

let current: renderer.ReactTestRenderer | null = null;

const renderScreen = async (): Promise<renderer.ReactTestRenderer> => {
  await act(async () => {
    current = renderer.create(<SearchScreen />, { wrapper: providers } as any);
  });
  return current as renderer.ReactTestRenderer;
};

/** 提交一次关键词搜索并等待异步结果写回 */
const submitSearch = async (tree: renderer.ReactTestRenderer, term: string) => {
  await act(async () => {
    findByLabel(tree, "搜索关键词").props.onChangeText(term);
  });
  await act(async () => {
    findByLabel(tree, "搜索关键词").props.onSubmitEditing();
  });
  await act(async () => {});
};

afterEach(() => {
  if (current) {
    act(() => current?.unmount());
    current = null;
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  mockRemoteState.lastMessage = null;
  mockRemoteState.targetPage = null;
  mockSearchAllSources.mockResolvedValue({
    groups: [],
    sources: [],
    done: 0,
    total: 0,
    fallback: false,
  });
  mockSearchSongHits.mockResolvedValue([]);
});

describe("搜索界面（SEARCH-UI-R5）", () => {
  it("首屏只展示搜索相关内容：输入引导，不再有榜单与猜你想搜", async () => {
    const tree = await renderScreen();
    const all = textOf(tree);

    expect(all).toContain("搜索");
    expect(all).toContain("输入片名、剧集、歌曲或歌手开始搜索");
    expect(all).not.toContain("猜你想搜");
    expect(all).not.toContain("完整榜单");
    expect(all).not.toContain("榜单索引");
    expect(all).not.toContain("搜索结果");
  });

  it("输入框可编辑、可聚焦（TV 端唤出输入法的前提）", async () => {
    const tree = await renderScreen();
    const input = findByLabel(tree, "搜索关键词");

    expect(input).toBeTruthy();
    expect(input.props.editable).toBe(true);
    expect(input.props.focusable).toBe(true);
    expect(input.props.showSoftInputOnFocus).toBe(true);
  });

  it("输入文字会更新输入框内容", async () => {
    const tree = await renderScreen();
    const input = findByLabel(tree, "搜索关键词");

    await act(async () => {
      input.props.onChangeText("繁花");
    });

    const updated = findByLabel(tree, "搜索关键词");
    expect(updated.props.value).toBe("繁花");
  });

  it("提交搜索会调用聚合接口并渲染影视结果卡", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group({ sourceCount: 5, items: new Array(5).fill(hit()) })],
      sources: [{ key: "a", name: "源A", status: "ok", count: 5, ms: 100 }],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "庆余年",
      expect.objectContaining({ signal: expect.anything() }),
    );
    await act(async () => {});
    expect(textOf(tree)).toContain("搜索结果");
    expect(textOf(tree)).toContain("庆余年");
  });

  it("搜索同时匹配歌曲：展示歌曲分区，点击歌曲跳转音乐页播放", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [{ key: "a", name: "源A", status: "ok", count: 1, ms: 10 }],
      done: 1,
      total: 1,
      fallback: false,
    });
    mockSearchSongHits.mockResolvedValue([
      song(),
      song({ id: "netease-2", title: "七里香", artist: "周杰伦", providerId: "2" }),
    ]);

    const tree = await renderScreen();
    await submitSearch(tree, "周杰伦");

    expect(mockSearchSongHits).toHaveBeenCalledWith(
      "周杰伦",
      expect.objectContaining({ signal: expect.anything() }),
    );
    const all = textOf(tree);
    expect(all).toContain("影视");
    expect(all).toContain("歌曲");
    expect(all).toContain("晴天");
    expect(all).toContain("周杰伦");
    expect(all).toContain("2 首歌曲");

    const songRow = findByLabel(tree, "播放歌曲 晴天");
    expect(songRow).toBeTruthy();
    await act(async () => {
      songRow.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/music",
        params: expect.objectContaining({ q: "晴天", play: "晴天", artist: "周杰伦" }),
      }),
    );
  });

  it("只有歌曲命中时也能出结果，不显示「没有找到」", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [],
      sources: [{ key: "a", name: "源A", status: "empty", count: 0, ms: 10 }],
      done: 1,
      total: 1,
      fallback: false,
    });
    mockSearchSongHits.mockResolvedValue([song()]);

    const tree = await renderScreen();
    await submitSearch(tree, "晴天");

    const all = textOf(tree);
    expect(all).toContain("晴天");
    expect(all).not.toContain("没有找到「晴天」");
    expect(findByLabel(tree, "播放歌曲 晴天")).toBeTruthy();
  });

  it("搜索完成后可再次输入并搜索，输入框始终保持可编辑", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    // 搜索后再次聚焦输入框（模拟用户第二次想输入）
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onFocus();
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("繁花");
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onSubmitEditing();
    });
    await act(async () => {});

    expect(mockSearchAllSources).toHaveBeenLastCalledWith(
      "繁花",
      expect.objectContaining({ signal: expect.anything() }),
    );
    // 「唤出键盘」入口必须一直在，聚焦后仍可重新调出输入法
    expect(findByLabel(tree, "唤出键盘")).toBeTruthy();
  });

  it("清空搜索框：点清空按钮清空正文与结果，回到初始输入引导", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");
    expect(textOf(tree)).toContain("搜索结果");

    const clearBtn = findByLabel(tree, "清空搜索框");
    expect(clearBtn).toBeTruthy();
    await act(async () => {
      clearBtn.props.onPress();
    });

    expect(findByLabel(tree, "搜索关键词").props.value).toBe("");
    const all = textOf(tree);
    expect(all).not.toContain("搜索结果");
    expect(all).toContain("输入片名、剧集、歌曲或歌手开始搜索");
    // 清空后按钮隐藏（没有内容可清）
    expect(findByLabel(tree, "清空搜索框")).toBeFalsy();
    // 清空后仍可继续输入
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("繁花");
    });
    expect(findByLabel(tree, "搜索关键词").props.value).toBe("繁花");
  });

  it("多源卡片点击先展开源列表，不直接跳详情", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [
        group({
          sourceCount: 2,
          items: [
            hit({ source: "a", source_name: "源A" }),
            hit({ source: "b", source_name: "源B", id: "2" }),
          ],
        }),
      ],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    expect(textOf(tree)).toContain("选择来源 (2)");

    await act(async () => {
      findClickableByText(tree, "庆余年").props.onPress();
    });

    const after = textOf(tree);
    expect(after).toContain("源A");
    expect(after).toContain("源B");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("单源卡片点击直接进详情，带上源与片名", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    expect(textOf(tree)).toContain("查看详情");

    await act(async () => {
      findClickableByText(tree, "庆余年").props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/detail",
        params: expect.objectContaining({ source: "src-a", q: "庆余年" }),
      }),
    );
  });

  it("搜索失败展示错误与重新搜索入口", async () => {
    mockSearchAllSources.mockRejectedValue(new Error("全部采集源均不可用"));

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    const all = textOf(tree);
    expect(all).toContain("全部采集源均不可用");
    expect(all).toContain("重新搜索");
  });

  it("空结果提示没找到，并给出清空重搜", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [],
      sources: [{ key: "a", name: "源A", status: "empty", count: 0, ms: 10 }],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "不存在的片");

    const all = textOf(tree);
    expect(all).toContain("没有找到「不存在的片」");
    expect(all).toContain("清空重搜");
  });

  it("加载中展示「正在检索」提示", async () => {
    mockSearchAllSources.mockImplementation(() => new Promise(() => {}));
    mockSearchSongHits.mockImplementation(() => new Promise(() => {}));

    const tree = await renderScreen();
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆余年");
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onSubmitEditing();
    });
    await act(async () => {});

    const all = textOf(tree);
    expect(all).toMatch(/正在检索/);
    expect(all).toContain("结果会随各源返回陆续出现");
  });

  it("远程输入回填：收到消息后自动填入并搜索", async () => {
    mockRemoteState.lastMessage = "繁花_1700000000000";
    mockRemoteState.targetPage = "search";

    mockSearchAllSources.mockResolvedValue({
      groups: [group({ title: "繁花", key: "繁花|2023", year: "2023" })],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();

    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "繁花",
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(findByLabel(tree, "搜索关键词").props.value).toBe("繁花");
  });

  it("历史记录在聚焦时展示，并可点选直接发起搜索", async () => {
    const tree = await renderScreen();

    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onFocus();
    });
    expect(textOf(tree)).toContain("最近搜索");
    expect(textOf(tree)).toContain("繁花");

    await act(async () => {
      findByLabel(tree, "搜索历史 繁花").props.onPress();
    });
    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "繁花",
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("不再显示界面版本与构建指纹等更新信息", async () => {
    const tree = await renderScreen();
    const all = textOf(tree);

    expect(findByLabel(tree, "查看界面版本与构建指纹")).toBeFalsy();
    expect(all).not.toContain("界面版本");
    expect(all).not.toContain("构建指纹");
    expect(all).not.toContain("SEARCH-UI-R4");
    expect(all).not.toContain("重构版");
  });

  it("输入框聚焦后展开历史下拉，按输入过滤并可单条删除", async () => {
    const tree = await renderScreen();
    const input = findByLabel(tree, "搜索关键词");

    await act(async () => {
      input.props.onFocus();
    });
    expect(findByLabel(tree, "搜索历史下拉")).toBeTruthy();
    expect(findByLabel(tree, "删除历史 庆余年")).toBeTruthy();
    expect(findByLabel(tree, "删除历史 繁花")).toBeTruthy();

    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆");
    });
    expect(findByLabel(tree, "删除历史 庆余年")).toBeTruthy();
    expect(findByLabel(tree, "删除历史 繁花")).toBeFalsy();
  });

  it("空关键词提交给出「请输入搜索内容」提示且不发请求", async () => {
    const tree = await renderScreen();
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onSubmitEditing();
    });
    expect(textOf(tree)).toContain("请输入搜索内容");
    expect(mockSearchAllSources).not.toHaveBeenCalled();
    expect(mockSearchSongHits).not.toHaveBeenCalled();
  });

  it("结果超过 60 部分批渲染，可点「加载更多」展开", async () => {
    const many = Array.from({ length: 61 }, (_, i) =>
      group({
        key: `片${i + 1}|2024`,
        title: `影片-${i + 1}`,
        normalized: `影片${i + 1}`,
        year: "2024",
        score: 100 - i * 0.01,
      }),
    );
    mockSearchAllSources.mockResolvedValue({
      groups: many,
      sources: [{ key: "a", name: "源A", status: "ok", count: 61, ms: 10 }],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "影片");

    expect(textOf(tree)).toContain("加载更多（还有 1 部）");
    expect(textOf(tree)).not.toContain("影片-61");

    const more = findByLabel(tree, "加载更多结果");
    expect(more).toBeTruthy();
    await act(async () => {
      more.props.onPress();
    });
    expect(textOf(tree)).toContain("影片-61");
    expect(textOf(tree)).not.toContain("加载更多（还有");
  }, 20000);

  it("有结果时可切换内容分区、分类筛选与排序", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [
        group({ key: "旧片|2001", title: "旧片", year: "2001", className: "电影", score: 90 }),
        group({ key: "新片|2024", title: "新片", year: "2024", className: "剧集", score: 80 }),
      ],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });
    mockSearchSongHits.mockResolvedValue([song()]);

    const tree = await renderScreen();
    await submitSearch(tree, "测试排序");

    // 默认按相关度：旧片(90) 在前
    const before = textOf(tree);
    expect(before.indexOf("旧片")).toBeLessThan(before.indexOf("新片"));

    // 切到按年份排序：新片(2024) 排到前面
    const sortByYear = findByLabel(tree, "按年份排序");
    expect(sortByYear).toBeTruthy();
    await act(async () => {
      sortByYear.props.onPress();
    });
    const byYear = textOf(tree);
    expect(byYear.indexOf("新片")).toBeLessThan(byYear.indexOf("旧片"));

    // 分类筛选：选「电影」后只剩旧片
    await act(async () => {
      findByLabel(tree, "筛选 电影").props.onPress();
    });
    const filtered = textOf(tree);
    expect(filtered).toContain("旧片");
    expect(filtered).not.toContain("新片");

    // 内容切换：只看歌曲时影视标题消失，只看影视时歌曲消失
    await act(async () => {
      findByLabel(tree, "切换 歌曲").props.onPress();
    });
    const onlySong = textOf(tree);
    expect(onlySong).toContain("晴天");
    expect(onlySong).not.toContain("旧片");

    await act(async () => {
      findByLabel(tree, "切换 影视").props.onPress();
    });
    const onlyVideo = textOf(tree);
    expect(onlyVideo).not.toContain("晴天");
    expect(onlyVideo).toContain("旧片");
  });

  it("源状态概览随各源状态渲染，失败源给出重试入口", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [
        { key: "ok", name: "源A", status: "ok", count: 1, ms: 50 },
        { key: "bad", name: "源B", status: "timeout", count: 0, ms: 8000 },
      ],
      done: 2,
      total: 2,
      fallback: false,
    });

    const tree = await renderScreen();
    await submitSearch(tree, "庆余年");

    expect(findByLabel(tree, "源状态概览")).toBeTruthy();
    expect(textOf(tree)).toContain("重试 1 个失败源");
    expect(textOf(tree)).toContain("部分源未返回结果");
    expect(textOf(tree)).toContain("⏱ 源B 超时");
  });

  it("首屏直接展示最近搜索，不聚焦输入框也能用遥控器点选并搜索", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group({ title: "繁花", key: "繁花|2023", year: "2023" })],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    expect(findByLabel(tree, "最近搜索面板")).toBeTruthy();
    const recent = findByLabel(tree, "最近搜索 繁花");
    expect(recent).toBeTruthy();

    await act(async () => {
      recent.props.onPress();
    });
    await act(async () => {});
    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "繁花",
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("焦点从输入框移入历史行时下拉不卸载，确认后直接用该历史词搜索", async () => {
    const tree = await renderScreen();
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onFocus();
    });
    expect(findByLabel(tree, "搜索历史下拉")).toBeTruthy();

    // 遥控器向下移动焦点：输入框先失焦，随后历史行获得焦点
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onBlur();
    });
    const row = findByLabel(tree, "搜索历史 繁花");
    await act(async () => {
      row.props.onFocus?.();
    });

    expect(findByLabel(tree, "搜索历史下拉")).toBeTruthy();
    await act(async () => {
      findByLabel(tree, "搜索历史 繁花").props.onPress();
    });
    await act(async () => {});
    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "繁花",
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("输入停顿后自动触发搜索：无需退出输入模式或再点搜索按钮", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onFocus();
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆余年");
    });

    // 防抖未到时不发请求
    expect(mockSearchAllSources).not.toHaveBeenCalled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    await act(async () => {});

    expect(mockSearchAllSources).toHaveBeenCalledWith(
      "庆余年",
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(findByLabel(tree, "搜索关键词").props.value).toBe("庆余年");
    expect(textOf(tree)).toContain("搜索结果");
    // 自动搜索后收起历史下拉，把结果区域让出来；输入框仍在（未退出输入模式）
    expect(findByLabel(tree, "搜索历史下拉")).toBeFalsy();
  });

  it("连续输入只触发最后一次自动搜索，历史不堆积半截关键词", async () => {
    mockSearchAllSources.mockResolvedValue({
      groups: [group()],
      sources: [],
      done: 1,
      total: 1,
      fallback: false,
    });

    const tree = await renderScreen();
    const input = findByLabel(tree, "搜索关键词");
    await act(async () => {
      input.props.onFocus();
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆余");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await act(async () => {
      findByLabel(tree, "搜索关键词").props.onChangeText("庆余年");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    await act(async () => {});

    const terms = mockSearchAllSources.mock.calls.map((args) => args[0]);
    expect(terms).toEqual(["庆余年"]);
  });
});
