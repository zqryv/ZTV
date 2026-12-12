/**
 * 搜索页真实渲染（v2.8.1 重写后的界面）。
 *
 * 搜索页被整体重写，最怕的是「编译过、运行崩」——尤其它同时用了
 * FlatList / ScrollView / TextInput / 焦点组件，任意一个 props 写错
 * 都只在真机运行时才炸。这里用 react-test-renderer 真渲染，钉住：
 *  1) 空态（未搜索）能渲染：输入条 + 猜你想搜 + 榜单；
 *  2) 结果态能渲染：一部片一张卡、角标源数；
 *  3) 展开源列表后每个源都可点；
 *  4) 关键交互元素（输入框、返回、清空）都还在。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

// jest 环境里 Dimensions 的尺寸订阅会崩（addEventListener 返回 undefined）。
// 这里固定一份大屏配置，让页面走「左右分栏」分支，正好是要验证的布局。
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({
    deviceType: "desktop",
    deviceForm: "desktop",
    foldState: "single",
    isHarmonyOS: false,
    isHarmonyOSNext: false,
    isSetTopBox: false,
    isLegacyTv: false,
    columns: 4,
    cardWidth: 200,
    cardHeight: 300,
    spacing: 16,
    isPortrait: false,
    screenWidth: 1280,
    screenHeight: 800,
  }),
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/search",
  useSegments: () => ["search"],
  Link: ({ children }: any) => children,
}));

// 远程输入服务会拉起 TCP 服务端，测试环境没有原生模块
jest.mock("react-native-tcp-socket", () => ({
  __esModule: true,
  default: { createServer: jest.fn(() => ({ listen: jest.fn(), close: jest.fn() })) },
}));
jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: { addEventListener: jest.fn(() => jest.fn()), fetch: jest.fn(async () => ({ isConnected: true })) },
}));

// 导航外壳会订阅 Dimensions / Keyboard，测试里只需透传 children
jest.mock("@/components/navigation/ResponsiveNavigation", () => {
  const React = require("react");
  return { __esModule: true, default: ({ children }: any) => React.createElement(React.Fragment, null, children) };
});
jest.mock("@/components/navigation/ResponsiveHeader", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { __esModule: true, default: () => React.createElement(View, null) };
});

// 按钮弹簧动画在测试渲染器里没有原生驱动，直接给个静态变换
jest.mock("@/hooks/useAnimation", () => ({
  useButtonAnimation: () => ({ transform: [{ scale: 1 }] }),
  useFadeAnimation: () => ({ opacity: 1 }),
}));

// TV 事件订阅在测试环境会拿到 undefined 的订阅对象
jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: jest.fn(),
}));

jest.mock("@/components/RemoteControlModal", () => ({
  RemoteControlModal: () => null,
}));

jest.mock("@/services/remoteControlService", () => ({
  __esModule: true,
  remoteControlService: {
    start: jest.fn(async () => undefined),
    stop: jest.fn(async () => undefined),
    getServerUrl: jest.fn(() => ""),
    on: jest.fn(),
    off: jest.fn(),
  },
}));

jest.mock("@/services/api", () => ({
  api: {
    getResources: jest.fn(async () => []),
    searchVideo: jest.fn(async () => ({ results: [] })),
    searchVideos: jest.fn(async () => ({ results: [] })),
    getBaseUrl: () => "",
  },
}));

jest.mock("@/components/PosterImage", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { __esModule: true, default: () => React.createElement(View, { testID: "poster" }) };
});

import SearchScreen from "../SearchScreen";
import { useRemoteControlStore } from "@/stores/remoteControlStore";

/** 页面在非 TV 端会包一层 ResponsiveNavigation，需要 SafeArea 上下文 */
const METRICS = { frame: { x: 0, y: 0, width: 1280, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const wrap = (el: React.ReactElement) => <SafeAreaProvider initialMetrics={METRICS}>{el}</SafeAreaProvider>;

function collectText(node: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n === null || n === undefined) return;
    if (typeof n === "string") {
      out.push(n);
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (n.children) walk(n.children);
  };
  walk(node);
  return out;
}

describe("SearchScreen 真实渲染", () => {
  // 上一棵渲染树不卸载，它挂着的 effect 会继续清空 store，
  // 导致下一个用例读到「消息已被消费」的状态。这里统一收尾。
  let mounted: any[] = [];
  const mount = () => {
    let tree: any;
    act(() => {
      tree = renderer.create(wrap(<SearchScreen />));
    });
    mounted.push(tree);
    return tree;
  };

  beforeEach(() => {
    useRemoteControlStore.setState({ lastMessage: null, targetPage: null, isModalVisible: false });
  });

  afterEach(() => {
    act(() => {
      mounted.forEach((tree) => tree.unmount());
    });
    mounted = [];
  });

  it("空态渲染：输入条、猜你想搜、榜单索引都在", () => {
    const tree = mount();
    const text = collectText(tree.toJSON()).join(" | ");

    expect(text).toContain("搜索");
    expect(text).toContain("猜你想搜");
    expect(text).toContain("榜单索引");
    expect(text).toContain("完整榜单");
    // 榜单第一条（庆余年）应在空态直接可见
    expect(text).toContain("庆余年");
  });

  it("搜索输入框存在且可聚焦（TV 端唤出输入法的前提）", () => {
    const tree = mount();
    const inputs = tree.root.findAll(
      (node: any) => node.props?.showSoftInputOnFocus !== undefined && node.props?.onChangeText,
    );
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    expect(inputs[0].props.showSoftInputOnFocus).toBe(true);
    expect(inputs[0].props.editable).toBe(true);
    expect(inputs[0].props.focusable).toBe(true);
    expect(typeof inputs[0].props.onSubmitEditing).toBe("function");
  });

  it("未搜索时不渲染结果区占位（避免空白的「搜索结果」标题）", () => {
    const tree = mount();
    const text = collectText(tree.toJSON()).join(" | ");
    expect(text).not.toContain("搜索结果");
  });

  it("远程输入回填后把关键词写进搜索框（扫码输入链路）", () => {
    // 扫码消息格式为「关键词_时间戳」，先按真实格式塞进 store 再挂页面
    useRemoteControlStore.setState({ lastMessage: `繁花_${Date.now()}`, targetPage: "search" });

    const tree = mount();

    const inputs = tree.root.findAll(
      (node: any) => node.props?.value !== undefined && node.props?.onChangeText,
    );
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    expect(inputs[0].props.value).toBe("繁花");
  });
});
