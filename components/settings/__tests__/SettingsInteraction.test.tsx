/**
 * 设置页交互回归防护（v2.8.1）。
 *
 * 早期版本在 SettingsSection 的外层 Pressable 上加了 focusable={false} /
 * accessible={false} / tabIndex={-1}，又把 API 输入框的 selection 做成受控，
 * 结果 TV 端无法进入 API 输入框、焦点链卡死并连带影响更新区按钮。
 * 这里用真实渲染把「可聚焦 + 可输入 + 遥控器 select 进入输入框」钉住。
 */
import React from "react";
import { Pressable, TextInput } from "react-native";
import renderer, { act } from "react-test-renderer";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { SettingsSection } from "../SettingsSection";
import { APIConfigSection } from "../APIConfigSection";

const mockSetApiBaseUrl = jest.fn();

jest.mock("@/hooks/useAnimation", () => ({
  useButtonAnimation: () => ({}),
}));

jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: jest.fn(),
}));

jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));

jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    // 全新设置默认预填 https://
    apiBaseUrl: "https://",
    setApiBaseUrl: mockSetApiBaseUrl,
    remoteInputEnabled: false,
  }),
}));

jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => ({ serverUrl: "" }),
}));


const mounted: any[] = [];

function mount(element: React.ReactElement) {
  let tree: any;
  act(() => {
    tree = renderer.create(element);
  });
  mounted.push(tree);
  return tree;
}

afterEach(() => {
  act(() => {
    mounted.splice(0).forEach((tree) => tree.unmount());
  });
  mockSetApiBaseUrl.mockClear();
  (useSafeTVEventHandler as jest.Mock).mockClear();
});

describe("设置页焦点与 API 输入交互", () => {
  it("可聚焦 SettingsSection 不禁用外层 Pressable 的焦点与无障碍可达性", () => {
    const onFocus = jest.fn();
    const onPress = jest.fn();
    const tree = mount(
      <SettingsSection focusable onFocus={onFocus} onPress={onPress}>
        <TextInput testID="inner-input" />
      </SettingsSection>,
    );

    const pressable = tree.root.findByType(Pressable);
    expect(pressable.props.focusable).not.toBe(false);
    expect(pressable.props.accessible).not.toBe(false);
    expect(pressable.props.tabIndex).not.toBe(-1);

    act(() => pressable.props.onFocus());
    expect(onFocus).toHaveBeenCalledTimes(1);

    act(() => pressable.props.onPress());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("API 输入框默认预填 https://、不受控 selection，输入内容能整体替换并触发变更回调", () => {
    const onChanged = jest.fn();
    const tree = mount(<APIConfigSection onChanged={onChanged} />);
    const input = tree.root.findByType(TextInput);

    expect(input.props.value).toBe("https://");
    expect(input.props.selection).toBeUndefined();
    expect(input.props.onSelectionChange).toBeUndefined();

    // 改为 http:// 时不能被强制补回 https:// 前缀
    act(() => input.props.onChangeText("http://192.168.1.5:3000"));
    expect(mockSetApiBaseUrl).toHaveBeenCalledWith("http://192.168.1.5:3000");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("遥控器 OK 键在进入 API 区块后能把焦点交给输入框，且监听不随聚焦重绑", () => {
    const apiTree = mount(<APIConfigSection onChanged={jest.fn()} />);
    const calls = (useSafeTVEventHandler as jest.Mock).mock.calls;
    expect(calls.length).toBe(1);
    const handler = calls[0][0];
    expect(typeof handler).toBe("function");

    const sectionPressable = apiTree.root.findByType(Pressable);
    const input = apiTree.root.findByType(TextInput);
    const focusSpy = jest.spyOn(input.instance, "focus").mockImplementation(() => {});

    // 未聚焦区块时不抢焦点
    act(() => handler({ eventType: "select" }));
    expect(focusSpy).not.toHaveBeenCalled();

    // 聚焦区块后按 select 应让 TextInput 获得焦点（handler 引用保持稳定）
    act(() => sectionPressable.props.onFocus());
    const latestCalls = (useSafeTVEventHandler as jest.Mock).mock.calls;
    expect(latestCalls[latestCalls.length - 1][0]).toBe(handler);
    act(() => handler({ eventType: "select" }));
    expect(focusSpy).toHaveBeenCalledTimes(1);
    focusSpy.mockRestore();
  });
});
