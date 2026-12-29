/**
 * 设置页底部固定「保存设置」按钮回归防护（v2.8.1）。
 *
 * 早期版本把保存按钮放在 KeyboardAwareScrollView 内，且内容容器与滚动区均设 flex:1，
 * 长设置内容会把底部按钮挤出可视区域；TV 端又用 section 计数在方向键 down 时强跳
 * 保存按钮，导致「添加视频源」表单的选择/添加按钮无法被遥控器命中。
 */
import React from "react";
import { ScrollView } from "react-native";
import renderer, { act } from "react-test-renderer";
import SettingsScreen from "../settings";
import { StyledButton } from "@/components/StyledButton";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";

const mockLoadSettings = jest.fn(async () => {});
const mockSaveSettings = jest.fn(async () => {});
const mockSetApiBaseUrl = jest.fn();
const mockCommitDraft = jest.fn(async () => ({ ok: true }));
const mockSetInputValue = jest.fn();

jest.mock("react-native-keyboard-aware-scroll-view", () => {
  const { ScrollView: RNScrollView } = require("react-native");
  return { KeyboardAwareScrollView: RNScrollView };
});
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/components/ThemedView", () => ({ ThemedView: ({ children }: any) => children }));
jest.mock("@/components/ThemedText", () => ({ ThemedText: () => null }));
jest.mock("@/hooks/useAnimation", () => ({ useButtonAnimation: () => ({}) }));
jest.mock("@/hooks/useSafeTVEventHandler", () => ({ useSafeTVEventHandler: jest.fn() }));
jest.mock("@/hooks/useThemeColor", () => ({ useThemeColor: () => "#000" }));
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));
jest.mock("@/utils/ResponsiveStyles", () => ({
  getCommonResponsiveStyles: () => ({ container: {} }),
}));
jest.mock("@/utils/DeviceUtils", () => ({ DeviceUtils: { getMinTouchTargetSize: () => 48 } }));
jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: Object.assign(
    () => ({
      loadSettings: mockLoadSettings,
      saveSettings: mockSaveSettings,
      setApiBaseUrl: mockSetApiBaseUrl,
      apiBaseUrl: "https://",
      m3uUrl: "",
      remoteInputEnabled: false,
      videoSource: { enabledAll: true, sources: {} },
      liveSources: [],
      liveBindings: { tv: null, mtv: null },
    }),
    { subscribe: () => () => {} },
  ),
}));
jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => ({ lastMessage: "", targetPage: null, clearMessage: jest.fn() }),
}));
jest.mock("@/components/settings/APIConfigSection", () => {
  const R = require("react");
  return { APIConfigSection: R.forwardRef(() => null) };
});
jest.mock("@/components/settings/TVSourcesSection", () => {
  const R = require("react");
  return {
    TVSourcesSection: R.forwardRef((_props: any, ref: any) => {
      R.useImperativeHandle(ref, () => ({
        commitDraft: mockCommitDraft,
        setInputValue: mockSetInputValue,
      }));
      return null;
    }),
  };
});
jest.mock("@/components/settings/RemoteInputSection", () => ({ RemoteInputSection: () => null }));
jest.mock("@/components/settings/DeviceInfoSection", () => ({ DeviceInfoSection: () => null }));
jest.mock("@/components/settings/UpdateSection", () => ({ UpdateSection: () => null }));
jest.mock("@/components/settings/VideoCacheSection", () => ({ VideoCacheSection: () => null }));
jest.mock("@/components/navigation/ResponsiveNavigation", () => ({
  __esModule: true,
  default: ({ children }: any) => children,
}));
jest.mock("@/components/navigation/ResponsiveHeader", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));

describe("设置页底部固定保存按钮", () => {
  beforeEach(() => {
    mockSaveSettings.mockClear();
    mockCommitDraft.mockClear();
    (useSafeTVEventHandler as jest.Mock).mockClear();
  });

  it("保存按钮常驻渲染在滚动容器之外，且可直接点击保存", async () => {
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<SettingsScreen />);
    });

    const scroll = tree!.root.findByType(ScrollView);
    const saveButton = tree!.root.findAllByType(StyledButton).find(
      (b) => b.props.testID === "settings-save-button",
    );
    expect(saveButton).toBeDefined();
    expect(saveButton!.props.text).toBe("保存设置");
    expect(saveButton!.props.disabled).toBe(false);
    expect(saveButton!.props.accessibilityLabel).toBe("保存设置");

    // 关键：保存按钮不得位于滚动容器内部，否则长内容会把它挤出可视区
    expect(scroll.findAllByType(StyledButton).some((b) => b.props.testID === "settings-save-button")).toBe(false);

    await act(async () => {
      await saveButton!.props.onPress();
    });
    expect(mockCommitDraft).toHaveBeenCalledTimes(1);
    expect(mockSaveSettings).toHaveBeenCalledTimes(1);

    act(() => tree!.unmount());
  });

  it("TV 方向键不再被业务处理器抢走，避免跳过表单按钮", () => {
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<SettingsScreen />);
    });
    const handler = (useSafeTVEventHandler as jest.Mock).mock.calls[0][0];
    expect(typeof handler).toBe("function");
    // down / up 不再由业务层处理，完全交给焦点引擎
    expect(() => act(() => handler({ eventType: "down" }))).not.toThrow();
    expect(() => act(() => handler({ eventType: "up" }))).not.toThrow();
    act(() => tree!.unmount());
  });
});
