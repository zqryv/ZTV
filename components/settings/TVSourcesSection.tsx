import React, { useState, useRef, useImperativeHandle, forwardRef } from "react";
import {
  View,
  TextInput,
  StyleSheet,
  Alert,
  Keyboard,
} from "react-native";
import Toast from "react-native-toast-message";
import { ThemedText } from "@/components/ThemedText";
import { StyledButton } from "@/components/StyledButton";
import { FocusableTextInput } from "@/components/FocusableTextInput";
import { SettingsSection } from "./SettingsSection";
import { Colors } from "@/constants/Colors";
import { useSettingsStore } from "@/stores/settingsStore";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { testM3uUrl } from "@/services/m3u";
import {
  isPresetLiveSourceId,
  LIVE_SOURCE_SLOTS,
  LIVE_SLOT_LABELS,
  M3uSource,
  M3uTestResult,
} from "@/constants/LiveSources";

/**
 * 给每个用户自定义源生成可读的来源说明。
 * CK-TV 移植绑定的内置电视台源已移除，所有电视源均由用户自行添加（对齐 OrionTV 最新版行为）。
 */
export const describeSourceProvenance = (source: M3uSource): string[] => {
  const hostMatch = source.url.match(/^https?:\/\/([^/]+)/i);
  const host = hostMatch ? hostMatch[1] : "";
  if (/iptv-org/.test(source.url)) {
    return [
      `来源类型：用户添加的上游清单（原始出处：iptv-org/iptv 开源直播清单）`,
      `完整地址：${source.url}`,
    ];
  }
  return [
    `来源类型：用户自定义 M3U 地址（未随应用内置，归属与维护由源提供方决定）`,
    `源站域名：${host || source.url}`,
  ];
};

interface TVSourcesSectionProps {
  onChanged: () => void;
  onFocus?: () => void;
}

export interface TVSourcesSectionRef {
  /** 供遥控器远程输入使用：把文本写入当前正在编辑的输入框（名称/地址） */
  setInputValue: (value: string) => void;
  /** 供设置页底部「保存设置」提交尚未入库的表单草稿，确保修改不会静默丢失 */
  commitDraft: () => Promise<{ ok: boolean; error?: string }>;
}

export const TVSourcesSection = forwardRef<TVSourcesSectionRef, TVSourcesSectionProps>(
  ({ onChanged, onFocus }, ref) => {
    const {
      liveSources,
      liveBindings,
      addLiveSource,
      updateLiveSource,
      removeLiveSource,
      bindLiveSource,
      remoteInputEnabled,
    } = useSettingsStore();
    const { deviceType } = useResponsiveLayout();
    const { serverUrl } = useRemoteControlStore();

    const [focusedInput, setFocusedInput] = useState<"name" | "url" | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [nameInput, setNameInput] = useState("");
    /** 完整地址（保留用户输入的 http:// 或 https://，不再拆固定前缀） */
    const [urlInput, setUrlInput] = useState("");
    const [saving, setSaving] = useState(false);
    const [testingId, setTestingId] = useState<string | null>(null);
    const [testResults, setTestResults] = useState<Record<string, M3uTestResult>>({});
    const nameInputRef = useRef<TextInput>(null);
    const urlInputRef = useRef<TextInput>(null);
    const focusedFieldRef = useRef<"name" | "url" | null>(null);
    const savingRef = useRef(false);

    /** 组合完整地址：允许直接写 http/https，或只填域名自动补 https:// */
    const buildFullUrl = (rawText: string): string => {
      const raw = rawText.trim();
      if (!raw) return "";
      return /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    };

    useImperativeHandle(ref, () => ({
      setInputValue: (value: string) => {
        // 写入当前聚焦的输入框；TV 上可先用遥控器聚焦名称或地址框再远程输入
        if (focusedFieldRef.current === "name") setNameInput(value);
        else setUrlInput(value);
        onChanged();
      },
      commitDraft: () => commitSourceForm(),
    }));

    const markChanged = () => onChanged();

    /** 收起系统键盘并释放输入框焦点（不修改已输入内容，不抢其它控件焦点） */
    const dismissInputs = () => {
      nameInputRef.current?.blur();
      urlInputRef.current?.blur();
      Keyboard.dismiss();
      focusedFieldRef.current = null;
      setFocusedInput(null);
    };

    /**
     * 说明：早期版本在这里用全局 TV handler 把 left/right/select 强行切回输入框，
     * 导致用户在地址框输入后按方向键永远跳回输入框、按 OK 也落在输入框上，
     * 「完成」「添加源」按钮无法选中。方向键与 OK 现完全交回系统焦点引擎处理。
     */

    const resetForm = () => {
      setEditingId(null);
      setNameInput("");
      setUrlInput("");
    };

    /** 提交当前表单草稿（供「添加源/保存修改」与底部「保存设置」共用） */
    const commitSourceForm = async (): Promise<{ ok: boolean; error?: string }> => {
      if (savingRef.current) return { ok: false, error: "正在保存视频源" };
      const url = buildFullUrl(urlInput);
      const hasNameDraft = nameInput.trim().length > 0;
      if (!url) {
        // 只填了名称未填地址时明确报错，避免点底部「保存设置」后草稿静默丢失
        if (hasNameDraft) return { ok: false, error: "请填写视频源地址后再保存设置" };
        return { ok: true };
      }
      if (!/^https?:\/\/[^\s/]+/i.test(url)) {
        return { ok: false, error: "地址格式不正确，请输入 http:// 或 https:// 开头的地址" };
      }
      savingRef.current = true;
      setSaving(true);
      try {
        if (editingId) {
          await updateLiveSource(editingId, { name: nameInput, url });
        } else {
          const config = await addLiveSource(nameInput, url);
          // 首次添加即自动绑定到「电视」入口，用户添加完即可直接选择/使用，
          // 不必再回到列表里找「绑定」按钮（与「添加视频源」预期流程一致）。
          const sources = Array.isArray(config?.sources) ? config.sources : [];
          const added = [...sources].reverse().find((s) => s.url === url);
          if (added && !liveBindings.tv) {
            await bindLiveSource("tv", added.id);
          }
        }
        dismissInputs();
        resetForm();
        setTestResults({});
        markChanged();
        return { ok: true };
      } catch {
        return { ok: false, error: "保存视频源失败，请稍后重试" };
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    };

    const handleSaveSource = async () => {
      const url = buildFullUrl(urlInput);
      if (!url) {
        Toast.show({ type: "error", text1: "请输入视频源地址" });
        return;
      }
      const wasEditing = !!editingId;
      const result = await commitSourceForm();
      if (!result.ok) {
        Toast.show({ type: "error", text1: result.error || "保存视频源失败" });
        return;
      }
      Toast.show({
        type: "success",
        text1: wasEditing ? "已更新视频源" : "已添加视频源",
        text2: url,
      });
    };

    /** 点击「完成」：先收起键盘；若名称与地址都已填写，顺手完成保存，方便电视用户一键完成 */
    const handleFinish = () => {
      const hasCompleteInput = nameInput.trim().length > 0 && urlInput.trim().length > 0;
      if (hasCompleteInput && !savingRef.current) {
        void handleSaveSource();
      } else {
        dismissInputs();
      }
    };

    const handleEdit = (source: M3uSource) => {
      setEditingId(source.id);
      setNameInput(source.name);
      setUrlInput(source.url);
      setTimeout(() => urlInputRef.current?.focus(), 0);
    };

    const handleDelete = (source: M3uSource) => {
      Alert.alert("删除直播源", `确定删除「${source.name}」吗？已绑定该源的入口将被清除。`, [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: async () => {
            await removeLiveSource(source.id);
            const nextResults = { ...testResults };
            delete nextResults[source.id];
            setTestResults(nextResults);
            if (editingId === source.id) resetForm();
            markChanged();
          },
        },
      ]);
    };

    const handleTest = async (source: M3uSource) => {
      setTestingId(source.id);
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[source.id];
        return next;
      });
      const result = await testM3uUrl(source.url);
      setTestResults((prev) => ({ ...prev, [source.id]: result }));
      setTestingId(null);
    };

    const handleBind = async (slot: "tv" | "mtv", sourceId: string | null) => {
      await bindLiveSource(slot, sourceId);
      markChanged();
    };

    const isBindingTarget = (slot: "tv" | "mtv", source: M3uSource) =>
      liveBindings[slot] === source.id;

    // 是否显示远程输入提示（TV / 平板等非手机端）
    const showRemoteHint = deviceType !== "mobile" && remoteInputEnabled && serverUrl;

    return (
      <SettingsSection>
        <ThemedText style={[styles.sectionTitle, focusedInput !== null && styles.sectionTitleFocused]}>
          视频源设置（电视 M3U）
        </ThemedText>
        <ThemedText style={styles.hint}>
          管理自定义视频源，为首页「电视」入口指定要加载的 M3U 直播源；「K歌」为 KTV 点歌栏目，使用内置 KTV 曲库与在线搜索，无需绑定 M3U。
        </ThemedText>
        {showRemoteHint && (
          <ThemedText style={styles.remoteHint}>
            遥控器无法直接输入时，用手机访问 {serverUrl} 远程输入地址（写入最近聚焦的输入框）。
          </ThemedText>
        )}

        {/* 入口绑定区 */}
        <View style={styles.bindBlock}>
          {LIVE_SOURCE_SLOTS.filter((slot) => slot === "tv").map((slot) => {
            const bound = liveSources.find((s) => s.id === liveBindings[slot]);
            return (
              <View key={slot} style={styles.bindRow}>
                <ThemedText style={styles.bindLabel}>{LIVE_SLOT_LABELS[slot]} 入口</ThemedText>
                <ThemedText style={[styles.bindValue, !bound && styles.bindValueEmpty]}>
                  {bound ? bound.name : "未绑定"}
                </ThemedText>
                <StyledButton
                  text={bound ? "更换" : "选择"}
                  testID="live-source-cycle-button"
                  accessibilityLabel={bound ? "更换电视入口视频源" : "选择电视入口视频源"}
                  variant="primary"
                  onPress={() => {
                    // 在已有源之间循环切换；没有源时提示先添加
                    if (liveSources.length === 0) {
                      Toast.show({ type: "info", text1: "请先添加一个视频源" });
                      return;
                    }
                    const currentIndex = liveSources.findIndex((s) => s.id === liveBindings[slot]);
                    const nextIndex = (currentIndex + 1) % liveSources.length;
                    handleBind(slot, liveSources[nextIndex].id);
                  }}
                  style={styles.smallButton}
                  textStyle={styles.smallButtonText}
                />
                {bound && (
                  <StyledButton
                    text="清除"
                    variant="ghost"
                    onPress={() => handleBind(slot, null)}
                    style={styles.smallButton}
                    textStyle={styles.smallButtonText}
                  />
                )}
              </View>
            );
          })}
          <View style={styles.bindRow}>
            <ThemedText style={styles.bindLabel}>K歌 入口</ThemedText>
            <ThemedText style={styles.bindValue}>KTV 歌曲库（内置 KTV 曲源 + 在线搜索，无需绑定 M3U）</ThemedText>
          </View>
        </View>

        {/* 源管理设计说明（对齐 OrionTV 最新版：用户提供 M3U 直播源地址） */}
        <View style={styles.provenanceBox}>
          <ThemedText style={styles.provenanceTitle}>电视源管理设计</ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 源由用户自行添加：填写任意 M3U / M3U8 直播源地址即可加载频道，应用不预置任何电视台源（CK-TV 移植绑定源已移除）。
          </ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 可用性保障：支持「测试连接」校验地址有效性；央视等频道带 pa:// 频道号时，静态地址失效会自动向官方接口现取新地址。
          </ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 单频道支持多备用线路自动切换；源地址归属与维护由源提供方决定。
          </ThemedText>
        </View>

        {/* 已存在的源列表 */}
        <View style={styles.listBlock}>
          <View style={styles.sourceListHeader}>
            <ThemedText style={styles.subTitle}>直播源列表（{liveSources.length}）</ThemedText>
          </View>
          {liveSources.length === 0 ? (
            <ThemedText style={styles.formHint}>当前没有可用直播源，在下方表单填写名称与 M3U 地址即可添加。</ThemedText>
          ) : (
            <View style={styles.listScroll}>
              {liveSources.map((source) => {
                const result = testResults[source.id];
                const boundTo = LIVE_SOURCE_SLOTS.filter((slot) => slot === "tv" && isBindingTarget(slot, source))
                  .map((slot) => LIVE_SLOT_LABELS[slot])
                  .join(" / ");
                return (
                  <View key={source.id} style={styles.sourceItem}>
                    <View style={styles.sourceHeaderRow}>
                      <ThemedText style={styles.sourceName} numberOfLines={1}>
                        {source.name}
                      </ThemedText>
                      {boundTo ? (
                        <ThemedText style={styles.boundTag}>已绑定 {boundTo}</ThemedText>
                      ) : null}
                    </View>
                    <ThemedText style={styles.sourceUrl} numberOfLines={2}>
                      {source.url}
                    </ThemedText>
                    {describeSourceProvenance(source).map((line, idx) => (
                      <ThemedText key={`prov-${idx}`} style={styles.provenanceSmall}>
                        {line}
                      </ThemedText>
                    ))}
                    {result ? (
                      <ThemedText
                        style={[
                          styles.testResult,
                          result.ok ? styles.testOk : styles.testFail,
                        ]}
                      >
                        {result.ok
                          ? `连接成功 · ${result.channelCount} 个频道 · ${(result.durationMs / 1000).toFixed(1)}s`
                          : `连接失败 · ${result.error}`}
                      </ThemedText>
                    ) : null}
                    <View style={styles.sourceActions}>
                      <StyledButton
                        text={testingId === source.id ? "测试中..." : "测试连接"}
                        variant="ghost"
                        disabled={testingId === source.id}
                        onPress={() => handleTest(source)}
                        style={styles.smallButton}
                        textStyle={styles.smallButtonText}
                      />
                      <StyledButton
                        text={isBindingTarget("tv", source) ? "已绑定 电视" : "选择此源"}
                        testID="live-source-select-button"
                        accessibilityLabel={
                          isBindingTarget("tv", source)
                            ? `电视入口已选择 ${source.name}`
                            : `选择 ${source.name} 作为电视入口视频源`
                        }
                        variant={isBindingTarget("tv", source) ? "primary" : "ghost"}
                        onPress={() => handleBind("tv", source.id)}
                        style={styles.smallButton}
                        textStyle={styles.smallButtonText}
                      />
                      {!isPresetLiveSourceId(source.id) ? (
                        <StyledButton
                          text="编辑"
                          variant="ghost"
                          onPress={() => handleEdit(source)}
                          style={styles.smallButton}
                          textStyle={styles.smallButtonText}
                        />
                      ) : null}
                      <StyledButton
                        text="删除"
                        variant="ghost"
                        onPress={() => handleDelete(source)}
                        style={styles.smallButton}
                        textStyle={styles.smallButtonText}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* 新增 / 编辑视频源表单 */}
        <View style={styles.formBlock}>
          <View style={styles.formTitleRow}>
            <ThemedText style={styles.subTitle}>{editingId ? "编辑视频源" : "添加视频源"}</ThemedText>
            {/* 遥控器/触屏都可直达名称或地址输入框，避免 TV 上焦点难以落到输入框 */}
            <View style={styles.quickFocusRow}>
              <StyledButton
                text="输入/修改名称"
                testID="live-source-focus-name"
                variant="ghost"
                onPress={() => {
                  nameInputRef.current?.focus();
                }}
                style={styles.smallButton}
                textStyle={styles.smallButtonText}
              />
              <StyledButton
                text="输入/修改地址"
                testID="live-source-focus-url"
                variant="ghost"
                onPress={() => {
                  urlInputRef.current?.focus();
                }}
                style={styles.smallButton}
                textStyle={styles.smallButtonText}
              />
            </View>
          </View>
          <FocusableTextInput
            inputRef={nameInputRef}
            testID="live-source-name-input"
            accessibilityLabel="视频源名称输入框"
            style={[styles.input, focusedInput === "name" && styles.inputFocused]}
            inputStyle={styles.inputText}
            value={nameInput}
            onChangeText={(text) => {
              setNameInput(text);
              markChanged();
            }}
            onFocus={() => {
              focusedFieldRef.current = "name";
              setFocusedInput("name");
              onFocus?.();
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "name") focusedFieldRef.current = null;
              setFocusedInput((cur) => (cur === "name" ? null : cur));
            }}
            placeholder="视频源名称（如：我的私人源）"
            placeholderTextColor="#888"
            editable
            focusable
            showSoftInputOnFocus
            autoCorrect={false}
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => urlInputRef.current?.focus()}
          />
          <FocusableTextInput
            inputRef={urlInputRef}
            testID="live-source-url-input"
            accessibilityLabel="视频源地址输入框"
            style={[styles.input, focusedInput === "url" && styles.inputFocused]}
            inputStyle={styles.inputText}
            value={urlInput}
            onChangeText={(text) => {
              setUrlInput(text);
              markChanged();
            }}
            onFocus={() => {
              focusedFieldRef.current = "url";
              setFocusedInput("url");
              onFocus?.();
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "url") focusedFieldRef.current = null;
              setFocusedInput((cur) => (cur === "url" ? null : cur));
            }}
            placeholder="https://example.com/live.m3u8（也支持 http://）"
            placeholderTextColor="#888"
            editable
            focusable
            showSoftInputOnFocus
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            blurOnSubmit={true}
            onSubmitEditing={() => dismissInputs()}
          />
          <ThemedText style={styles.formHint}>
            名称与地址均可直接编辑；地址支持 http:// 与 https:// 完整地址，仅填域名时自动补 https://。
            输入完成后可按「完成」收起键盘（或一键保存），再点「添加源」保存视频源。
          </ThemedText>
          <View style={styles.formActions}>
            <StyledButton
              text={saving ? "保存中..." : editingId ? "保存修改" : "添加源"}
              accessibilityLabel={editingId ? "保存视频源修改" : "添加视频源"}
              testID="live-source-add-button"
              variant="primary"
              disabled={saving}
              onPress={() => void handleSaveSource()}
              style={styles.actionButton}
            />
            <StyledButton
              text="完成"
              accessibilityLabel="完成视频源输入"
              testID="live-source-finish-button"
              variant="ghost"
              disabled={saving}
              onPress={handleFinish}
              style={styles.actionButton}
            />
            {editingId ? (
              <StyledButton
                text="取消"
                variant="ghost"
                onPress={() => {
                  dismissInputs();
                  resetForm();
                }}
                style={styles.actionButton}
              />
            ) : null}
          </View>
        </View>
      </SettingsSection>
    );
  }
);

TVSourcesSection.displayName = "TVSourcesSection";

const styles = StyleSheet.create({
  sectionTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginBottom: 6,
  },
  sectionTitleFocused: {
    color: Colors.dark.primary,
  },
  hint: {
    fontSize: 12,
    color: "#9BA1A6",
    marginBottom: 12,
  },
  remoteHint: {
    fontSize: 12,
    color: Colors.dark.primary,
    marginBottom: 12,
  },
  subTitle: {
    fontSize: 14,
    fontWeight: "600",
    marginBottom: 8,
  },
  bindBlock: {
    marginBottom: 12,
  },
  bindRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    paddingVertical: 6,
    gap: 8,
  },
  bindLabel: {
    fontSize: 14,
    fontWeight: "600",
    minWidth: 72,
  },
  bindValue: {
    fontSize: 13,
    color: Colors.dark.primary,
    flexShrink: 1,
    marginRight: 4,
  },
  bindValueEmpty: {
    color: "#9BA1A6",
  },
  listBlock: {
    marginBottom: 12,
  },
  sourceListHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  provenanceBox: {
    padding: 10,
    marginBottom: 12,
    borderRadius: 8,
    backgroundColor: "rgba(0, 230, 168, 0.06)",
    borderWidth: 1,
    borderColor: "rgba(0, 230, 168, 0.25)",
  },
  provenanceTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: Colors.dark.primary,
    marginBottom: 4,
  },
  provenanceText: {
    fontSize: 11,
    color: "#C9D6D2",
    lineHeight: 17,
    marginTop: 2,
  },
  provenanceSmall: {
    fontSize: 10,
    color: "#9BA1A6",
    marginBottom: 3,
  },
  // 不再内嵌 ScrollView：由设置页外层滚动区统一滚动，避免 TV 焦点被嵌套滚动截获
  listScroll: {},
  sourceItem: {
    padding: 10,
    marginBottom: 8,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.04)",
    borderWidth: 1,
    borderColor: "#333",
  },
  sourceHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 2,
  },
  sourceName: {
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  boundTag: {
    fontSize: 11,
    color: Colors.dark.primary,
    marginLeft: 6,
  },
  sourceUrl: {
    fontSize: 11,
    color: "#9BA1A6",
    marginBottom: 6,
  },
  testResult: {
    fontSize: 12,
    marginBottom: 6,
  },
  testOk: {
    color: Colors.dark.primary,
  },
  testFail: {
    color: "#ff6b6b",
  },
  sourceActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  formBlock: {
    marginTop: 4,
  },
  formTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  quickFocusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  // 外层 Pressable 承接遥控器 OK / 点击 → focus() 进入编辑态；内层 TextInput 负责原生输入
  input: {
    height: 46,
    borderWidth: 1,
    borderColor: "#444",
    borderRadius: 8,
    paddingHorizontal: 12,
    backgroundColor: "#2a2a2c",
    marginBottom: 8,
  },
  inputText: {
    fontSize: 14,
    color: "white",
  },
  formHint: {
    fontSize: 11,
    color: "#9BA1A6",
    marginBottom: 8,
  },
  inputFocused: {
    borderWidth: 2,
    borderColor: Colors.dark.primary,
    backgroundColor: "rgba(0, 230, 168, 0.08)",
  },
  formActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 2,
  },
  actionButton: {
    minHeight: 40,
  },
  smallButton: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    minHeight: 32,
  },
  smallButtonText: {
    fontSize: 12,
  },
});
