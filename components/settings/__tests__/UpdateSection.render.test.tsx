/**
 * 更新面板渲染回归（v2.8.1 国内优先重建版）。
 * 钉住与 OrionTV 设置页一致的区块规格、自动检查开关、立即检查按钮，
 * 以及「国内更新」开关已移除（国内直连成为默认行为）。
 */
import React from "react";
import renderer, { act } from "react-test-renderer";
import { ThemedText } from "@/components/ThemedText";
import { FocusablePressable } from "@/components/FocusablePressable";
import { UpdateSection } from "../UpdateSection";

const mockCheckForUpdate = jest.fn();
const mockSetAutoCheckEnabled = jest.fn();

jest.mock("@/hooks/useAnimation", () => ({ useButtonAnimation: () => ({}) }));
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));
jest.mock("@/utils/DesignTokens", () => ({
  useCompactLayout: () => ({
    gapSm: 8, caption: 12, body: 14, radiusSm: 8, minTouchTarget: 48,
  }),
}));
jest.mock("@/stores/updateStore", () => ({
  useUpdateStore: () => ({
    currentVersion: "2.8.1",
    currentBuildId: "abcdef1234567890",
    remoteVersion: "",
    remoteBuildId: "",
    remoteBuiltAt: "",
    updateAvailable: false,
    downloading: false,
    checking: false,
    downloadProgress: 0,
    downloadStatusText: "",
    diagnostics: [],
    checkForUpdate: mockCheckForUpdate,
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    openBrowserDownload: jest.fn(),
    isLatestVersion: false,
    target: "android-tv",
    inAppInstall: true,
    assetName: "",
    error: null,
    lastCheckTime: 0,
    lastKnownVersion: "",
    autoCheckEnabled: true,
    setAutoCheckEnabled: mockSetAutoCheckEnabled,
  }),
}));

describe("设置页更新面板", () => {
  it("展示应用更新、自动检查开关与立即检查按钮，默认国内直连无需额外开关", () => {
    let tree: any;
    act(() => {
      tree = renderer.create(<UpdateSection />);
    });
    const texts = tree.root.findAllByType(ThemedText).map((node: any) =>
      Array.isArray(node.props.children) ? node.props.children.join("") : String(node.props.children ?? ""),
    );
    expect(texts.some((t: string) => t.includes("应用更新"))).toBe(true);
    expect(texts.some((t: string) => t.includes("自动检查更新"))).toBe(true);
    expect(texts).toContain("立即检查");
    expect(texts.some((t: string) => t.includes("国内更新"))).toBe(false);

    const pressables = tree.root.findAllByType(FocusablePressable);
    const checkBtn = pressables.find((p: any) => p.props.accessibilityLabel === "立即检查更新");
    expect(checkBtn).toBeDefined();
    act(() => checkBtn.props.onPress());
    expect(mockCheckForUpdate).toHaveBeenCalledWith(false);

    const toggle = pressables.find((p: any) => p.props.accessibilityRole === "switch");
    expect(toggle).toBeDefined();
    act(() => toggle.props.onPress());
    expect(mockSetAutoCheckEnabled).toHaveBeenCalledWith(false);

    act(() => tree.unmount());
  });
});
