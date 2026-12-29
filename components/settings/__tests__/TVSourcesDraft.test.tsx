/**
 * 视频源「选择与添加」流程回归防护（v2.8.1）。
 *
 * 1) 输入草稿可由底部「保存设置」通过 commitDraft 一并入库；
 * 2) 点击「添加源」按钮能真正添加并自动绑定到电视入口；
 * 3) 已有源可通过「选择此源」/「选择」按钮切换绑定；
 * 4) 区块内不使用嵌套 ScrollView，避免 TV 遥控器焦点被截获而选不中按钮。
 */
import React from "react";
import { ScrollView, TextInput } from "react-native";
import renderer, { act } from "react-test-renderer";
import Toast from "react-native-toast-message";
import { StyledButton } from "@/components/StyledButton";
import { TVSourcesSection, TVSourcesSectionRef } from "../TVSourcesSection";

let mockLiveSources: { id: string; name: string; url: string; createdAt: number }[] = [];
let mockLiveBindings: { tv: string | null; mtv: string | null } = { tv: null, mtv: null };
let seq = 0;

const mockAddLiveSource = jest.fn(async (name: string, url: string) => {
  const source = { id: `src-${++seq}`, name, url, createdAt: seq };
  mockLiveSources = [...mockLiveSources, source];
  return {
    version: 1,
    sources: mockLiveSources,
    bindings: { ...mockLiveBindings },
  };
});
const mockBindLiveSource = jest.fn(async (slot: "tv" | "mtv", sourceId: string | null) => {
  mockLiveBindings = { ...mockLiveBindings, [slot]: sourceId };
  return {
    version: 1,
    sources: mockLiveSources,
    bindings: { ...mockLiveBindings },
  };
});
const mockUpdateLiveSource = jest.fn(async () => ({
  version: 1,
  sources: mockLiveSources,
  bindings: { ...mockLiveBindings },
}));
const mockRemoveLiveSource = jest.fn(async () => ({
  version: 1,
  sources: mockLiveSources,
  bindings: { ...mockLiveBindings },
}));

jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    get liveSources() { return mockLiveSources; },
    get liveBindings() { return mockLiveBindings; },
    addLiveSource: mockAddLiveSource,
    updateLiveSource: mockUpdateLiveSource,
    removeLiveSource: mockRemoveLiveSource,
    bindLiveSource: mockBindLiveSource,
    remoteInputEnabled: false,
  }),
}));
jest.mock("@/stores/remoteControlStore", () => ({
  useRemoteControlStore: () => ({ serverUrl: "" }),
}));
jest.mock("@/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ deviceType: "tv", spacing: 16 }),
}));
jest.mock("@/services/m3u", () => ({ testM3uUrl: jest.fn(async () => ({ ok: true })) }));
jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));

const findButton = (tree: renderer.ReactTestRenderer, testID: string) =>
  tree.root.findAllByType(StyledButton).find((b) => b.props.testID === testID);

jest.setTimeout(30000);

describe("视频源选择与添加流程", () => {
  let tree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    mockLiveSources = [];
    mockLiveBindings = { tv: null, mtv: null };
    seq = 0;
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (tree) act(() => tree!.unmount());
    tree = null;
  });

  it("提交未入库的名称与地址草稿并持久化，首次添加即绑定电视入口", async () => {
    const ref = React.createRef<TVSourcesSectionRef>();
    const onChanged = jest.fn();
    act(() => {
      tree = renderer.create(<TVSourcesSection ref={ref} onChanged={onChanged} />);
    });
    const inputs = tree!.root.findAllByType(TextInput);
    expect(inputs.length).toBeGreaterThanOrEqual(2);

    act(() => inputs[0].props.onChangeText("我的源"));
    act(() => inputs[1].props.onChangeText("https://example.com/live.m3u"));

    let result: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      result = await ref.current?.commitDraft();
    });

    expect(result).toEqual({ ok: true });
    expect(mockAddLiveSource).toHaveBeenCalledWith("我的源", "https://example.com/live.m3u");
    expect(mockBindLiveSource).toHaveBeenCalledWith("tv", "src-1");
    expect(onChanged).toHaveBeenCalled();
  });

  it("点击「添加源」按钮可完成添加，并给出成功提示；无嵌套 ScrollView 抢占焦点", async () => {
    act(() => {
      tree = renderer.create(<TVSourcesSection onChanged={jest.fn()} />);
    });
    expect(tree!.root.findAllByType(ScrollView).length).toBe(0);

    const inputs = tree!.root.findAllByType(TextInput);
    act(() => inputs[0].props.onChangeText("央视源"));
    act(() => inputs[1].props.onChangeText("http://192.168.1.5:3000/live.m3u8"));

    const addButton = findButton(tree!, "live-source-add-button");
    expect(addButton).toBeDefined();
    await act(async () => {
      await addButton!.props.onPress();
    });

    expect(mockAddLiveSource).toHaveBeenCalledWith("央视源", "http://192.168.1.5:3000/live.m3u8");
    expect(mockBindLiveSource).toHaveBeenCalledWith("tv", "src-1");
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", text1: "已添加视频源" }),
    );
    expect(JSON.stringify(tree!.toJSON())).toContain("http://192.168.1.5:3000/live.m3u8");
  });

  it("多个视频源可通过「选择此源」与顶部「选择/更换」按钮切换绑定", async () => {
    mockLiveSources = [
      { id: "a", name: "源 A", url: "https://a.example.com/live.m3u", createdAt: 1 },
      { id: "b", name: "源 B", url: "https://b.example.com/live.m3u", createdAt: 2 },
    ];
    mockLiveBindings = { tv: "a", mtv: null };
    act(() => {
      tree = renderer.create(<TVSourcesSection onChanged={jest.fn()} />);
    });

    // 顶部「更换」循环到下一个源
    const cycleButton = findButton(tree!, "live-source-cycle-button");
    expect(cycleButton!.props.text).toBe("更换");
    await act(async () => {
      await cycleButton!.props.onPress();
    });
    expect(mockBindLiveSource).toHaveBeenCalledWith("tv", "b");

    // 列表条的「已绑定 电视 / 选择此源」按钮可直接选中指定源
    const selectButtons = tree!.root
      .findAllByType(StyledButton)
      .filter((b) => b.props.testID === "live-source-select-button");
    expect(selectButtons.length).toBe(2);
    expect(selectButtons.some((b) => b.props.text === "已绑定 电视")).toBe(true);
    await act(async () => {
      await selectButtons[0].props.onPress();
    });
    expect(mockBindLiveSource).toHaveBeenCalledWith("tv", "a");
  });

  it("只填名称不填地址时明确报错，避免静默丢草稿", async () => {
    const ref = React.createRef<TVSourcesSectionRef>();
    act(() => {
      tree = renderer.create(<TVSourcesSection ref={ref} onChanged={jest.fn()} />);
    });
    const inputs = tree!.root.findAllByType(TextInput);
    act(() => inputs[0].props.onChangeText("只填了名称"));

    let result: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      result = await ref.current?.commitDraft();
    });

    expect(result?.ok).toBe(false);
    expect(result?.error).toContain("请填写视频源地址");
    expect(mockAddLiveSource).not.toHaveBeenCalled();
  });
});
