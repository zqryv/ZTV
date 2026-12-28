/**
 * 视频源表单草稿提交回归防护（v2.8.1）。
 *
 * 用户在 TVSourcesSection 输入名称/地址后，可直接点设置页底部「保存设置」；
 * 此时应先通过 commitDraft 入库，避免「保存成功」提示后草稿静默丢失。
 */
import React from "react";
import { TextInput } from "react-native";
import renderer, { act } from "react-test-renderer";
import { TVSourcesSection, TVSourcesSectionRef } from "../TVSourcesSection";

const mockAddLiveSource = jest.fn(async (name: string, url: string) => ({
  version: 1,
  sources: [{ id: "src-1", name, url, createdAt: 1 }],
  bindings: { tv: null, mtv: null },
}));

jest.mock("@/stores/settingsStore", () => ({
  useSettingsStore: () => ({
    liveSources: [],
    liveBindings: { tv: null, mtv: null },
    addLiveSource: mockAddLiveSource,
    updateLiveSource: jest.fn(),
    removeLiveSource: jest.fn(),
    bindLiveSource: jest.fn(),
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

describe("视频源草稿随底部保存一起入库", () => {
  let tree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    mockAddLiveSource.mockClear();
  });

  afterEach(() => {
    if (tree) act(() => tree!.unmount());
    tree = null;
  });

  it("提交未入库的名称与地址草稿并持久化", async () => {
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
    expect(onChanged).toHaveBeenCalled();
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
