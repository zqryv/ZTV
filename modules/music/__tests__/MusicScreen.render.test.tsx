/**
 * 在线音乐页渲染测试（MUSIC-UI-R2）。
 *
 * 守住本轮反馈中最容易回归的几条路径：
 *  1) 首屏渲染：全宽结果区 + 搜索框 + 板块 + 添加入口齐全，首屏自动加载推荐；
 *  2) 搜索框可输入：改词、提交会携带关键词调用 loadMusicCore 并渲染结果；
 *  3) 添加音乐源：名称 / 艺术家 / 分类 / 地址四个输入框均可输入，
 *     保存时把分类一起写入 store；
 *  4) 播放反馈：点曲目后底部迷你播放条出现、当前曲目卡片有「播放中」状态，
 *     点开可展开完整播放器（尺寸受控，不常驻占屏）。
 *
 * 沿用项目既有约定：`react-test-renderer` 真实渲染，不引入额外测试库依赖。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";

jest.setTimeout(30000);

// ── 存储：audioStore 会读写 AsyncStorage ────────────────────────────────────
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
const mockBack = jest.fn();
let mockParams: Record<string, string | undefined> = {};
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: any) => children,
  usePathname: () => "/music",
  useSegments: () => [],
}));

// 页面用 useFocusEffect 在失焦时停止播放；测试环境没有 NavigationContainer，
// 用 useEffect 模拟「进入页面即聚焦、卸载即失焦」。
jest.mock("@react-navigation/native", () => {
  const ReactLib = require("react");
  return {
    useFocusEffect: (callback: () => void | (() => void)) => {
      ReactLib.useEffect(() => callback(), [callback]);
    },
  };
});

jest.mock("@/components/navigation/ResponsiveNavigation", () => ({
  __esModule: true,
  default: ({ children }: any) => children,
}));
jest.mock("@/components/navigation/ResponsiveHeader", () => ({
  __esModule: true,
  default: () => null,
}));

// ── 响应式布局与统一标尺：固定为大屏电视 ──────────────────────────────────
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

// ── 动画 / TV 事件 / 渐变 / Toast ─────────────────────────────────────────
jest.mock("@/hooks/useAnimation", () => ({
  useButtonAnimation: () => ({ transform: [{ scale: 1 }] }),
  useScale: () => ({ animatedStyle: {} }),
  useFade: () => ({ animatedStyle: {}, fadeIn: jest.fn(), fadeOut: jest.fn() }),
}));

jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: jest.fn(),
  default: jest.fn(),
}));

jest.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children, style }: any) => {
    const ReactLib = require("react");
    const { View } = require("react-native");
    return ReactLib.createElement(View, { style }, children);
  },
}));

jest.mock("react-native-toast-message", () => ({
  __esModule: true,
  default: { show: jest.fn(), hide: jest.fn() },
}));

// ── 音频播放器：内存假实现，play 时回推一个「播放中」状态 ──────────────────
const INITIAL_STATE = {
  isPlaying: false,
  isLoading: false,
  positionMs: 0,
  durationMs: 0,
  didFinish: false,
  error: null as string | null,
};
let statusListener: ((state: any) => void) | null = null;
const mockPlay = jest.fn(async (..._args: any[]) => {
  statusListener?.({ ...INITIAL_STATE, isPlaying: true, durationMs: 240000, positionMs: 1000 });
  return true;
});
const mockAudioPlayer = {
  setListener: jest.fn((listener: any) => {
    statusListener = listener;
  }),
  play: (...args: any[]) => mockPlay(...args),
  stop: jest.fn(async () => {
    statusListener?.(INITIAL_STATE);
  }),
  toggle: jest.fn(async () => undefined),
  seekTo: jest.fn(async (_ms?: number) => undefined),
  setVolume: jest.fn(async (_v?: number) => undefined),
  hasActiveSound: jest.fn(() => false),
};
jest.mock("@/services/audioPlayer", () => ({
  audioPlayer: {
    setListener: (listener: any) => mockAudioPlayer.setListener(listener),
    play: (...args: any[]) => mockAudioPlayer.play(...args),
    stop: () => mockAudioPlayer.stop(),
    toggle: () => mockAudioPlayer.toggle(),
    seekTo: (ms: number) => mockAudioPlayer.seekTo(ms),
    setVolume: (v: number) => mockAudioPlayer.setVolume(v),
    hasActiveSound: () => mockAudioPlayer.hasActiveSound(),
  },
  INITIAL_AUDIO_STATE: INITIAL_STATE,
}));

// ── 数据层：可预测的假数据，专注界面行为 ──────────────────────────────────
const track = (over: Record<string, unknown> = {}) => ({
  id: "t-1",
  title: "晴天",
  artist: "周杰伦",
  album: "叶惠美",
  url: "",
  accent: "#00E6A8",
  source: "网易云",
  provider: "netease",
  providerId: "1",
  durationLabel: "04:29",
  ...over,
});

const mockLoadMusicCore = jest.fn(async () => ({
  tracks: [
    track(),
    track({ id: "t-2", title: "七里香", artist: "周杰伦", providerId: "2", durationLabel: "04:59" }),
  ],
  fromCache: false,
}));
const mockPreparePlayback = jest.fn(async (t: any) => ({
  track: t,
  url: "https://cdn.example.com/a.mp3",
  fallbackUrls: [],
  quality: "320",
}));

jest.mock("../musicCore", () => ({
  loadMusicCore: (...args: any[]) => mockLoadMusicCore(...(args as [])),
  preparePlayback: (...args: any[]) => mockPreparePlayback(...(args as [any])),
  recordMusicFailure: jest.fn(),
  restoreMusicQuery: jest.fn(async () => ""),
}));

const mockLoadChart = jest.fn(async () => [
  track({ id: "chart-1", title: "热歌第一", providerId: "101" }),
]);
jest.mock("@/services/onlineMusic", () => ({
  MUSIC_CHARTS: [
    { id: "3778678", name: "热歌榜", description: "当下最热" },
    { id: "3779629", name: "新歌榜", description: "新歌速递" },
  ],
  loadChart: (...args: any[]) => mockLoadChart(...(args as [])),
}));

jest.mock("@/services/musicApi", () => ({
  MUSIC_PROVIDERS: [
    { id: "netease", name: "网易云" },
    { id: "kuwo", name: "酷我" },
  ],
  QUALITY_LABELS: { "128": "标准 128K", "192": "较高 192K", "320": "高品质 320K", "999": "无损 SQ" },
}));

// 必须在 mock 之后引入
// eslint-disable-next-line import/first
import MusicScreen from "../MusicScreen";
// eslint-disable-next-line import/first
import { useAudioStore } from "@/stores/audioStore";

// ── 渲染树工具（与搜索页测试同一套写法） ────────────────────────────────────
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

const textOf = (tree: renderer.ReactTestRenderer): string =>
  flatten(tree.toJSON())
    .filter((node) => typeof node === "string")
    .join(" ");

const findAllByPredicate = (tree: renderer.ReactTestRenderer, predicate: (node: any) => boolean) =>
  tree.root.findAll((node) => {
    try {
      return predicate(node);
    } catch {
      return false;
    }
  }, { deep: true });

const findByLabel = (tree: renderer.ReactTestRenderer, label: string): any => {
  const hits = findAllByPredicate(tree, (node: any) => node?.props?.accessibilityLabel === label);
  return hits.length > 0 ? hits[0] : undefined;
};

const findByPlaceholder = (tree: renderer.ReactTestRenderer, placeholder: string): any => {
  const hits = findAllByPredicate(
    tree,
    (node: any) => node?.props?.placeholder === placeholder && typeof node?.props?.onChangeText === "function",
  );
  return hits.length > 0 ? hits[hits.length - 1] : undefined;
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
    current = renderer.create(<MusicScreen />, { wrapper: providers } as any);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return current as renderer.ReactTestRenderer;
};

const resetStore = () => {
  statusListener = null;
  useAudioStore.getState().setOnlineTracks([]);
  useAudioStore.setState({
    tracks: [],
    favorites: [],
    history: [],
    currentTrackId: null,
    activePlaylistId: "playlist-all",
    repeatMode: "all",
    shuffle: false,
    volume: 1,
    quality: "320",
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  resetStore();
});

afterEach(async () => {
  if (current) {
    await act(async () => {
      current?.unmount();
    });
    current = null;
  }
});

describe("MusicScreen（MUSIC-UI-R2）", () => {
  it("首屏渲染：标题、搜索框、板块、添加入口与首屏推荐加载齐全", async () => {
    const tree = await renderScreen();
    const text = textOf(tree);

    expect(text).toContain("在线音乐");
    expect(text).toContain("2.8.1");
    expect(text).toContain("晴天");
    expect(text).toContain("七里香");
    expect(text).toContain("精选榜单");
    // 搜索框可编辑（真实 TextInput 挂载）
    const input = findByPlaceholder(tree, "搜索歌名 / 歌手 / 专辑");
    expect(input).toBeTruthy();
    // 板块与功能入口
    for (const label of ["推荐板块", "搜索板块", "榜单板块", "收藏板块", "最近板块"]) {
      expect(findByLabel(tree, label)).toBeTruthy();
    }
    expect(findByLabel(tree, "添加音源")).toBeTruthy();
    expect(findByLabel(tree, "唤出键盘")).toBeTruthy();
    // 首屏自动加载推荐
    expect(mockLoadMusicCore).toHaveBeenCalledWith("latest", "", "全部", "all");
  });

  it("搜索框可输入关键词并提交搜索，结果渲染在列表中", async () => {
    const tree = await renderScreen();
    mockLoadMusicCore.mockClear();
    mockLoadMusicCore.mockResolvedValueOnce({
      tracks: [track({ id: "s-1", title: "稻香", artist: "周杰伦", providerId: "9" })],
      fromCache: false,
    });

    const input = findByPlaceholder(tree, "搜索歌名 / 歌手 / 专辑");
    await act(async () => {
      input.props.onChangeText("稻香");
    });
    const updated = findByPlaceholder(tree, "搜索歌名 / 歌手 / 专辑");
    expect(updated.props.value).toBe("稻香");

    await act(async () => {
      updated.props.onSubmitEditing();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockLoadMusicCore).toHaveBeenCalledWith("latest", "稻香", "全部", "all");
    const text = textOf(tree);
    expect(text).toContain("搜索结果");
    expect(text).toContain("稻香");
  });

  it("添加音乐源：名称 / 艺术家 / 分类 / 地址均可输入并保存分类", async () => {
    const tree = await renderScreen();

    await act(async () => {
      findByLabel(tree, "添加音源").props.onPress();
    });

    const titleInput = findByPlaceholder(tree, "名称（如：我的歌单 01）");
    const artistInput = findByPlaceholder(tree, "艺术家（选填）");
    const genreInput = findByPlaceholder(tree, "分类（如：流行 / 轻音乐，选填）");
    const urlInput = findByPlaceholder(tree, "example.com/music.mp3");
    expect(titleInput).toBeTruthy();
    expect(artistInput).toBeTruthy();
    expect(genreInput).toBeTruthy();
    expect(urlInput).toBeTruthy();

    await act(async () => {
      titleInput.props.onChangeText("我的歌单");
    });
    await act(async () => {
      findByPlaceholder(tree, "艺术家（选填）").props.onChangeText("周杰伦");
    });
    await act(async () => {
      findByPlaceholder(tree, "分类（如：流行 / 轻音乐，选填）").props.onChangeText("流行");
    });
    await act(async () => {
      findByPlaceholder(tree, "example.com/music.mp3").props.onChangeText("cdn.example.com/song.mp3");
    });

    // 分类输入框的值已回写，快捷标签也在
    expect(findByPlaceholder(tree, "分类（如：流行 / 轻音乐，选填）").props.value).toBe("流行");
    expect(findByLabel(tree, "选择分类 摇滚")).toBeTruthy();

    await act(async () => {
      await findByLabel(tree, "保存并播放新音源").props.onPress();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const saved = useAudioStore.getState().tracks.find((t) => t.title === "我的歌单");
    expect(saved).toBeTruthy();
    expect(saved?.artist).toBe("周杰伦");
    expect(saved?.genre).toBe("流行");
    expect(saved?.url).toBe("https://cdn.example.com/song.mp3");
    expect(mockPreparePlayback).toHaveBeenCalled();
  });

  it("点播曲目后出现底部迷你播放条与播放中反馈，可展开完整播放器", async () => {
    const tree = await renderScreen();

    const card = findAllByPredicate(
      tree,
      (node: any) => node?.props?.accessibilityLabel === "晴天 - 周杰伦" && typeof node?.props?.onPress === "function",
    );
    expect(card.length).toBeGreaterThan(0);

    await act(async () => {
      await card[card.length - 1].props.onPress();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockPlay).toHaveBeenCalledWith(
      "https://cdn.example.com/a.mp3",
      [],
      expect.objectContaining({ headers: undefined }),
    );

    const text = textOf(tree);
    // 迷你播放条出现，当前卡片带「播放中」状态
    expect(text).toContain("播放中");
    expect(findByLabel(tree, "展开播放器")).toBeTruthy();
    // 播放器默认不展开（不占屏），点开后才出现完整控制面板
    expect(findByLabel(tree, "收起播放器")).toBeFalsy();

    await act(async () => {
      findByLabel(tree, "展开播放器").props.onPress();
    });
    expect(findByLabel(tree, "收起播放器")).toBeTruthy();
    expect(findByLabel(tree, "播放或暂停")).toBeTruthy();
    expect(findByLabel(tree, "上一首")).toBeTruthy();
    expect(findByLabel(tree, "下一首")).toBeTruthy();
  });

  it("遥控器聚焦曲目卡片时出现醒目焦点高亮与「已选中」角标", async () => {
    const tree = await renderScreen();
    const focusables = findAllByPredicate(
      tree,
      (node: any) =>
        node?.props?.accessibilityLabel === "晴天 - 周杰伦" && typeof node?.props?.onFocus === "function",
    );
    expect(focusables.length).toBeGreaterThan(0);
    const card = focusables[focusables.length - 1];

    await act(async () => {
      card.props.onFocus({});
    });

    // 聚焦后出现明确的「已选中」角标
    expect(textOf(tree)).toContain("已选中");

    // 焦点样式：4px 亮边（#9CFFE4）+ 提亮底色 + 放大
    const styled = findAllByPredicate(
      tree,
      (node: any) => node?.props?.accessibilityLabel === "晴天 - 周杰伦" && node?.props?.style,
    );
    const styleList = styled.flatMap((node: any) =>
      Array.isArray(node.props.style) ? node.props.style : [node.props.style],
    );
    const flat: any[] = [];
    const collect = (value: any) => {
      if (!value) return;
      if (Array.isArray(value)) {
        value.forEach(collect);
        return;
      }
      if (typeof value === "object") flat.push(value);
    };
    collect(styleList);
    expect(flat.some((item) => item.borderWidth >= 4 && item.borderColor === "#9CFFE4")).toBe(true);
    expect(flat.some((item) => Array.isArray(item.transform) && item.transform[0]?.scale > 1)).toBe(true);

    await act(async () => {
      card.props.onBlur({});
    });
    expect(textOf(tree)).not.toContain("已选中");
  });

  it("专辑封面与榜单封面保持 1:1 方形比例，不再被拉成扁长条", async () => {
    const tree = await renderScreen();
    const ratios: number[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      const style = node.props?.style;
      const list = Array.isArray(style) ? style : [style];
      for (const item of list) {
        if (item && typeof item === "object" && typeof item.aspectRatio === "number") {
          ratios.push(item.aspectRatio);
        }
      }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(tree.toJSON());

    expect(ratios.length).toBeGreaterThan(0);
    expect(ratios.every((ratio) => ratio === 1)).toBe(true);
  });
});
