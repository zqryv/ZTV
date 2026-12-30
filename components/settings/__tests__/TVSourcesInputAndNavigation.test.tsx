/**
 * 设置页「添加源」输入框可输入性与上下焦点导航回归（v2.8.1）。
 *
 * 1) 名称/地址框必须显式 editable + focusable + showSoftInputOnFocus；
 * 2) 外层 Pressable 承接遥控器 OK / 点击并调用 TextInput.focus()，
 *    解决 Android TV 上「方向键选中输入框但按 OK 不弹输入法、打不出字」；
 * 3) FocusableTextInput 合并外部 onFocus/onBlur，不覆盖内部焦点高亮态；
 * 4) 输入框正常接收 onChangeText 并保存为视频源。
 */
import React from "react";
import { Pressable, TextInput } from "react-native";
import renderer, { act } from "react-test-renderer";
import { FocusableTextInput } from "@/components/FocusableTextInput";
import { TVSourcesSection } from "../TVSourcesSection";

const mockAddLiveSource = jest.fn(async (name: string, url: string) => ({
  version: 1,
  sources: [{ id: "src-1", name, url, createdAt: 1 }],
  bindings: { tv: "src-1", mtv: null },
}));
const mockBindLiveSource = jest.fn(async () => ({}));
const mockFocus = jest.fn();
const mockBlur = jest.fn();

// 用属性描述符拷贝 react-native 导出（不触发其内部懒加载 getter），
// 仅替换 TextInput 为带 focus/blur spy 的组件，验证「按 OK / 点击整行 → 显式 focus()」。
jest.mock("react-native", () => {
  const RN = jest.requireActual("react-native");
  const React = require("react");
  const descriptors = Object.getOwnPropertyDescriptors(RN);
  const MockTextInput = React.forwardRef((props: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({ focus: mockFocus, blur: mockBlur }));
    return React.createElement("TextInput", props);
  });
  MockTextInput.displayName = "MockTextInput";
  descriptors.TextInput = {
    value: MockTextInput,
    enumerable: true,
    configurable: true,
    writable: true,
  };
  return Object.defineProperties({}, descriptors);
});

jest.mock("react-native-toast-message", () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));
jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => ({ serverUrl: null }),
}));
jest.mock("@/services/m3u", () => ({
  testM3uUrl: jest.fn(async () => ({ ok: true, channelCount: 1, durationMs: 10 })),
}));
jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    liveSources: [],
    liveBindings: { tv: null, mtv: null },
    addLiveSource: mockAddLiveSource,
    updateLiveSource: jest.fn(async () => ({})),
    removeLiveSource: jest.fn(async () => ({})),
    bindLiveSource: mockBindLiveSource,
    remoteInputEnabled: false,
  }),
}));

describe("设置页添加源输入框可输入与焦点可达", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("FocusableTextInput 按 OK / 点击整行显式 focus，且合并外部 onFocus/onBlur", () => {
    const inputRef = React.createRef<TextInput>();
    const onFocus = jest.fn();
    const onBlur = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    act(() => {
      tree = renderer.create(
        <FocusableTextInput
          inputRef={inputRef}
          value=""
          onChangeText={jest.fn()}
          placeholder="测试输入框"
          onFocus={onFocus}
          onBlur={onBlur}
        />,
      );
    });

    const pressable = tree.root.findByType(Pressable);
    act(() => pressable.props.onPress());
    expect(mockFocus).toHaveBeenCalledTimes(1);

    const input = tree.root.findByType(TextInput);
    act(() => input.props.onFocus());
    expect(onFocus).toHaveBeenCalledTimes(1);
    act(() => input.props.onBlur());
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("添加源名称与地址框均可输入，按 OK 进入编辑态并可保存", async () => {
    let tree!: renderer.ReactTestRenderer;

    act(() => {
      tree = renderer.create(<TVSourcesSection onChanged={jest.fn()} />);
    });

    const inputs = tree.root.findAllByType(TextInput);
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    for (const input of inputs.slice(0, 2)) {
      expect(input.props.editable).not.toBe(false);
      expect(input.props.focusable).not.toBe(false);
      expect(input.props.showSoftInputOnFocus).toBe(true);
    }

    // 输入框外层包裹可聚焦 Pressable：TV 方向键选中后按 OK 调用 focus() 弹出输入法
    const inputRows = tree.root.findAllByType(FocusableTextInput);
    expect(inputRows.length).toBeGreaterThanOrEqual(2);
    act(() => inputRows[0].findByType(Pressable).props.onPress());
    expect(mockFocus).toHaveBeenCalled();

    act(() => inputs[0].props.onChangeText("我的直播源"));
    act(() => inputs[1].props.onChangeText("https://example.com/live.m3u8"));
    expect(inputs[0].props.value).toBe("我的直播源");
    expect(inputs[1].props.value).toBe("https://example.com/live.m3u8");

    const addButton = tree.root
      .findAllByProps({ testID: "live-source-add-button" })
      .find((n) => typeof n.props.onPress === "function");
    expect(addButton).toBeDefined();
    await act(async () => {
      await addButton!.props.onPress();
    });
    expect(mockAddLiveSource).toHaveBeenCalledWith("我的直播源", "https://example.com/live.m3u8");
    expect(mockBindLiveSource).toHaveBeenCalledWith("tv", expect.anything());
  });
});
