/**
 * 设置页「添加视频源」回归测试（第十六轮）：
 * 复现历史问题（全局 TV handler 抢走 left/right/select，导致按钮无法选中），
 * 验证输入名称与地址后可点击「添加源」「完成」并正确保存、收起键盘。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Keyboard } from "react-native";
import Toast from "react-native-toast-message";
import { TVSourcesSection } from "../settings/TVSourcesSection";

const mockAddLiveSource = jest.fn(async () => ({}));
const mockUpdateLiveSource = jest.fn(async () => ({}));
const mockRemoveLiveSource = jest.fn(async () => ({}));
const mockRestoreBuiltin = jest.fn(async () => ({}));
const mockBindLiveSource = jest.fn(async () => ({}));
const mockOnChanged = jest.fn();
const mockTVHandlerHook = jest.fn();

jest.mock("@/hooks/useSafeTVEventHandler", () => ({
  useSafeTVEventHandler: (handler: unknown) => mockTVHandlerHook(handler),
}));

jest.mock("react-native-toast-message", () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16, isSetTopBox: false }),
}));

jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => ({ serverUrl: null }),
}));

jest.mock("@/services/m3u", () => ({
  testM3uUrl: jest.fn(async () => ({ ok: true, channelCount: 10, durationMs: 100 })),
}));

jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    liveSources: [
      { id: "preset-tv-cktv", name: "内置精选电视源", url: "builtin://tv-cktv", createdAt: 0 },
    ],
    liveBindings: { tv: "preset-tv-cktv", mtv: null },
    addLiveSource: mockAddLiveSource,
    updateLiveSource: mockUpdateLiveSource,
    removeLiveSource: mockRemoveLiveSource,
    restoreBuiltinLiveSources: mockRestoreBuiltin,
    bindLiveSource: mockBindLiveSource,
    remoteInputEnabled: false,
  }),
}));

describe("TVSourcesSection 添加视频源焦点与保存", () => {
  jest.setTimeout(20000);
  let dismissSpy: jest.SpyInstance;
  let tree!: renderer.ReactTestRenderer;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAddLiveSource.mockResolvedValue({});
    dismissSpy = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => undefined);
    jest.spyOn(Keyboard, "isVisible").mockReturnValue(false);
  });

  afterEach(() => {
    if (tree) tree.unmount();
    dismissSpy.mockRestore();
    jest.restoreAllMocks();
  });

  const renderSection = async (ref?: React.Ref<any>) => {
    await act(async () => {
      tree = renderer.create(<TVSourcesSection ref={ref} onChanged={mockOnChanged} />);
    });
  };

  it("不注册全局 TV 按键拦截器，输入名称与 http 地址后点击「添加源」成功保存", async () => {
    await renderSection();

    // 核心根因断言：组件绝不能注册全局 left/right/select 劫持器
    expect(mockTVHandlerHook).not.toHaveBeenCalled();

    const nameInput = tree.root.findByProps({ testID: "live-source-name-input" });
    const urlInput = tree.root.findByProps({ testID: "live-source-url-input" });
    const addButton = tree.root.findByProps({ testID: "live-source-add-button" });
    const finishButton = tree.root.findByProps({ testID: "live-source-finish-button" });
    expect(addButton.props.disabled).toBe(false);
    expect(finishButton.props.disabled).toBe(false);

    await act(async () => {
      nameInput.props.onFocus();
      nameInput.props.onChangeText("我的私人源");
      urlInput.props.onFocus();
      urlInput.props.onChangeText("http://example.com/live.m3u8");
    });

    await act(async () => {
      await addButton.props.onPress();
    });

    // http:// 必须原样保留，不被改成 https:// 或重复拼接 https://
    expect(mockAddLiveSource).toHaveBeenCalledTimes(1);
    expect(mockAddLiveSource).toHaveBeenCalledWith("我的私人源", "http://example.com/live.m3u8");
    expect(dismissSpy).toHaveBeenCalled();
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    expect(mockOnChanged).toHaveBeenCalled();

    // 保存成功后表单重置、输入框失去焦点，「完成」「添加源」依然可点
    expect(tree.root.findByProps({ testID: "live-source-name-input" }).props.value).toBe("");
    expect(tree.root.findByProps({ testID: "live-source-url-input" }).props.value).toBe("");
    expect(tree.root.findByProps({ testID: "live-source-add-button" }).props.disabled).toBe(false);
  });

  it("输入名称与省略协议的地址后点击「完成」可收起键盘并完成保存", async () => {
    await renderSection();
    const nameInput = tree.root.findByProps({ testID: "live-source-name-input" });
    const urlInput = tree.root.findByProps({ testID: "live-source-url-input" });

    await act(async () => {
      nameInput.props.onChangeText("HTTPS 源");
      urlInput.props.onChangeText("sub.example.com/ch.m3u8");
      urlInput.props.onSubmitEditing();
    });
    expect(dismissSpy).toHaveBeenCalled();
    expect(mockAddLiveSource).not.toHaveBeenCalled();

    await act(async () => {
      await tree.root.findByProps({ testID: "live-source-finish-button" }).props.onPress();
    });
    expect(mockAddLiveSource).toHaveBeenCalledWith("HTTPS 源", "https://sub.example.com/ch.m3u8");
    expect(dismissSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("只填一半时点「完成」仅收起键盘与释放焦点，不报错也不误保存", async () => {
    await renderSection();
    await act(async () => {
      tree.root.findByProps({ testID: "live-source-name-input" }).props.onChangeText("半成品");
      await tree.root.findByProps({ testID: "live-source-finish-button" }).props.onPress();
    });
    expect(mockAddLiveSource).not.toHaveBeenCalled();
    expect(dismissSpy).toHaveBeenCalled();
  }, 20000);

  it("支持手机远程输入写入当前聚焦的名称框或地址框", async () => {
    const ref = React.createRef<any>();
    await renderSection(ref);
    await act(async () => {
      tree.root.findByProps({ testID: "live-source-name-input" }).props.onFocus();
      ref.current.setInputValue("远程名称");
    });
    expect(tree.root.findByProps({ testID: "live-source-name-input" }).props.value).toBe("远程名称");

    await act(async () => {
      tree.root.findByProps({ testID: "live-source-name-input" }).props.onBlur();
      tree.root.findByProps({ testID: "live-source-url-input" }).props.onFocus();
      ref.current.setInputValue("http://lan.example/list.m3u");
    });
    expect(tree.root.findByProps({ testID: "live-source-url-input" }).props.value).toBe(
      "http://lan.example/list.m3u"
    );
  });
});
