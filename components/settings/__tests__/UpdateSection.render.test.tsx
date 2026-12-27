/**
 * 设置页「应用更新」面板的真实渲染（v2.8.1）。
 *
 * 静态校验只能证明「代码里有这些字符串」，证明不了「装上不会崩」。
 * 这个用例用 react-test-renderer 把 UpdateSection 真渲染一遍，重点看：
 *  1) 面板挂上后能正常渲染，不因某个 store 字段为 undefined 而崩；
 *  2) 开关开 / 关两态的文案与无障碍状态一致（读屏与遥控器都依赖它）；
 *  3) 有更新 / 无更新 / 检查失败三种局面下，动作按钮出现得对。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
}));

jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("expo-file-system", () => ({ documentDirectory: null }));
jest.mock("expo-intent-launcher", () => ({}));

// 用轻量宿主组件替换 FocusablePressable：它内部的 TouchableOpacity 会启动
// Animated 透明度动画，测试进程 teardown 后仍有定时器回调，导致 Jest 报
// 「environment after it has been torn down」。本用例只关心面板内容与 props，
// 焦点环行为由 FocusablePressable 自身覆盖。
jest.mock("../../FocusablePressable", () => {
  const ReactLib = require("react");
  const { View } = require("react-native");
  return {
    FocusablePressable: ({ children, ...props }: any) =>
      ReactLib.createElement(
        View,
        props,
        typeof children === "function" ? children({ focused: false }) : children,
      ),
  };
});

jest.mock("@/constants/BuildInfo", () => ({
  LOCAL_BUILD_INFO: { buildId: "local1111", version: "2.8.1", builtAt: "" },
  getLocalBuildId: () => "local1111",
}));

import { UpdateSection } from "../UpdateSection";
import { useUpdateStore } from "@/stores/updateStore";

/** 把渲染树里所有 Text 的内容摊平，便于断言文案 */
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

const mountedTrees: any[] = [];

function renderSection() {
  let tree: any;
  act(() => {
    tree = renderer.create(<UpdateSection />);
  });
  mountedTrees.push(tree);
  return { tree, text: collectText(tree.toJSON()).join(" | ") };
}

describe("UpdateSection 真实渲染", () => {
  afterEach(() => {
    act(() => {
      mountedTrees.splice(0).forEach((t) => t.unmount());
    });
  });

  beforeEach(() => {
    useUpdateStore.setState({
      currentVersion: "2.8.1",
      currentBuildId: "local1111",
      remoteVersion: "",
      remoteBuildId: "",
      remoteBuiltAt: "",
      updateAvailable: false,
      isLatestVersion: false,
      downloading: false,
      checking: false,
      downloadProgress: 0,
      error: null,
      lastCheckTime: 0,
      lastKnownVersion: "",
      autoCheckEnabled: true,
      target: "android",
      inAppInstall: true,
      assetName: "",
      releaseNotes: "",
    });
  });

  it("默认状态能渲染，且列出关键信息行", () => {
    const { text } = renderSection();
    expect(text).toContain("应用更新");
    expect(text).toContain("当前版本");
    expect(text).toContain("v2.8.1");
    expect(text).toContain("本机构建");
    expect(text).toContain("上次检查");
    // 从未检查过时不能显示 1970 / Invalid Date
    expect(text).toContain("尚未检查");
  });

  it("开关开启态：文案与开关状态一致", () => {
    useUpdateStore.setState({ autoCheckEnabled: true });
    const { text } = renderSection();
    expect(text).toContain("自动检查更新");
    expect(text).toContain("已开启");
    expect(text).toContain("每 12 小时");
  });

  it("开关关闭态：不再承诺任何自动检查", () => {
    useUpdateStore.setState({ autoCheckEnabled: false });
    const { text } = renderSection();
    expect(text).toContain("已关闭");
    expect(text).toContain("不会主动访问更新服务器");
    expect(text).not.toContain("每 12 小时");
  });

  it("开关具备 switch 无障碍角色，读屏能报出开 / 关", () => {
    useUpdateStore.setState({ autoCheckEnabled: false });
    let tree: any;
    act(() => {
      tree = renderer.create(<UpdateSection />);
    });
    mountedTrees.push(tree);
    const switches = tree.root.findAll(
      (node: any) =>
        node.props?.accessibilityRole === "switch" && typeof node.props?.onPress === "function",
    );
    expect(switches.length).toBeGreaterThanOrEqual(1);
    expect(switches[0].props.accessibilityState).toEqual({ checked: false });
  });

  it("检查失败时把原因显示出来，而不是一句「检查失败」", () => {
    useUpdateStore.setState({ error: "网络不可用，请检查连接" });
    const { text } = renderSection();
    expect(text).toContain("网络不可用，请检查连接");
    expect(text).toContain("检查结果");
  });

  it("发现新版本时出现「立即更新」，并显示远端版本与构建", () => {
    useUpdateStore.setState({
      updateAvailable: true,
      remoteVersion: "2.9.0",
      remoteBuildId: "aabbccdd11223344",
      remoteBuiltAt: "2026-12-01T00:00:00Z",
      assetName: "ZTV-v2.9.0-android.apk",
      inAppInstall: true,
    });
    const { text } = renderSection();
    expect(text).toContain("可更新 v2.9.0");
    expect(text).toContain("最新版本");
    expect(text).toContain("最新构建");
    expect(text).toContain("aabbccdd11223344");
    expect(text).toContain("ZTV-v2.9.0-android.apk");
    expect(text).toContain("立即更新");
  });

  it("不支持应用内安装时按钮是「前往下载页面」而不是「立即更新」", () => {
    useUpdateStore.setState({
      updateAvailable: true,
      remoteVersion: "2.9.0",
      inAppInstall: false,
      target: "ios",
    });
    const { text } = renderSection();
    expect(text).toContain("前往下载页面");
    expect(text).not.toContain("立即更新");
  });

  it("下载中显示进度、速度、来源并可取消", () => {
    useUpdateStore.setState({
      updateAvailable: true,
      remoteVersion: "2.9.0",
      downloading: true,
      downloadProgress: 42,
      downloadStage: "downloading",
      downloadSpeedBps: 320 * 1024,
      downloadEtaSeconds: 65,
      downloadSourceHost: "zqryv.github.io",
    });
    const { text } = renderSection();
    expect(text).toContain("正在多源并行下载安装包");
    expect(text).toContain("42%");
    expect(text).toContain("320 KB/s");
    expect(text).toContain("zqryv.github.io");
    expect(text).toContain("取消下载");
  });

  it("已是最新版本时不出现「立即更新」", () => {
    useUpdateStore.setState({ isLatestVersion: true, remoteVersion: "2.8.1" });
    const { text } = renderSection();
    expect(text).toContain("已是最新版本");
    expect(text).not.toContain("立即更新");
  });

  it("「国内更新」开关可渲染、有 switch 角色且开 / 关文案正确", () => {
    useUpdateStore.setState({ domesticUpdateEnabled: true });
    const { text } = renderSection();
    expect(text).toContain("国内更新");
    expect(text).toContain("已开启：只走自有 Pages 与国内加速镜像");

    act(() => useUpdateStore.setState({ domesticUpdateEnabled: false }));
    const off = renderSection();
    expect(off.text).toContain("自动选择线路");

    const tree = off.tree;
    const switches = tree.root.findAll(
      (node: any) =>
        node.props?.accessibilityRole === "switch" && typeof node.props?.onPress === "function",
    );
    expect(switches.length).toBeGreaterThanOrEqual(2);
    const labels = switches.map((n: any) => String(n.props?.accessibilityLabel ?? ""));
    expect(labels.some((label: string) => label.includes("国内更新"))).toBe(true);
  });

  it("更新区按钮可操作：立即检查、自动检查开关与立即更新均能触发对应动作", () => {
    const checkSpy = jest
      .spyOn(useUpdateStore.getState(), "checkForUpdate")
      .mockResolvedValue(undefined);
    const downloadSpy = jest
      .spyOn(useUpdateStore.getState(), "startDownload")
      .mockResolvedValue(undefined);
    const autoCheckSpy = jest
      .spyOn(useUpdateStore.getState(), "setAutoCheckEnabled")
      .mockResolvedValue(undefined);

    useUpdateStore.setState({
      checking: false,
      downloading: false,
      updateAvailable: true,
      remoteVersion: "2.9.0",
      inAppInstall: true,
    });
    const { tree } = renderSection();

    const findByLabel = (label: string) =>
      tree.root.findAll(
        (node: any) => node.type === "View" && node.props?.accessibilityLabel === label,
      );

    const checkBtn = findByLabel("立即检查更新");
    expect(checkBtn.length).toBe(1);
    expect(checkBtn[0].props.disabled).toBeFalsy();
    act(() => checkBtn[0].props.onPress());
    expect(checkSpy).toHaveBeenCalledWith(false);

    const updateBtn = findByLabel("立即更新并安装");
    expect(updateBtn.length).toBe(1);
    act(() => updateBtn[0].props.onPress());
    expect(downloadSpy).toHaveBeenCalledTimes(1);

    const autoSwitch = tree.root.findAll(
      (node: any) =>
        node.type === "View" &&
        node.props?.accessibilityRole === "switch" &&
        String(node.props?.accessibilityLabel ?? "").includes("自动检查更新"),
    );
    expect(autoSwitch.length).toBe(1);
    act(() => autoSwitch[0].props.onPress());
    expect(autoCheckSpy).toHaveBeenCalledTimes(1);

    checkSpy.mockRestore();
    downloadSpy.mockRestore();
    autoCheckSpy.mockRestore();
  });
});
