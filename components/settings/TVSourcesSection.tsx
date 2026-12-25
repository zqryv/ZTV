import React, { useState, useRef, useImperativeHandle, forwardRef } from "react";
import {
  View,
  TextInput,
  StyleSheet,
  ScrollView,
  Platform,
  Alert,
  Keyboard,
} from "react-native";
import Toast from "react-native-toast-message";
import { ThemedText } from "@/components/ThemedText";
import { StyledButton } from "@/components/StyledButton";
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
import {
  CKTV_UPSTREAM,
  LIVE_TV_CHANNELS,
} from "@/constants/LiveChannelSources";
import { BUILTIN_TV_M3U_URL } from "@/services/liveTv";

/** 给每个源（内置 / 用户自定义）生成可读的来源链路说明 */
export const describeSourceProvenance = (source: M3uSource): string[] => {
  if (isPresetLiveSourceId(source.id) || source.url === BUILTIN_TV_M3U_URL) {
    const dynamicCount = LIVE_TV_CHANNELS.filter((c) => c.code).length;
    return [
      `来源链路：官方直播源 / 央视网 HTML5 接口（${dynamicCount} 台支持动态取流） → ck_tv（${CKTV_UPSTREAM.repoUrl}） → 本项目本地快照`,
      `上游代码基线：src/lib/live.ts @ ${CKTV_UPSTREAM.liveTsCommit.slice(0, 10)} · src/lib/live-iptv.ts @ ${CKTV_UPSTREAM.liveIptvCommit.slice(0, 10)}`,
      `上游清单与原始文件地址：${CKTV_UPSTREAM.upstreamCnM3uRaw}（镜像可用 ${CKTV_UPSTREAM.upstreamCnM3uMirrors[0]}）`,
      `逐项频道溯源与剔除原因：constants/LiveChannelSources.ts（实测日期 ${CKTV_UPSTREAM.verifiedAt}，校验脚本 scripts/verifyLiveTvSources.js）`,
    ];
  }
  const hostMatch = source.url.match(/^https?:\/\/([^/]+)/i);
  const host = hostMatch ? hostMatch[1] : "";
  if (/iptv-org|ck_tv/.test(source.url)) {
    return [
      `来源类型：用户添加的上游清单（原始出处：${source.url.includes("iptv-org") ? "iptv-org/iptv 开源直播清单" : "ck_tv 仓库"}）`,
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
}

export const TVSourcesSection = forwardRef<TVSourcesSectionRef, TVSourcesSectionProps>(
  ({ onChanged, onFocus }, ref) => {
    const {
      liveSources,
      liveBindings,
      addLiveSource,
      updateLiveSource,
      removeLiveSource,
      restoreBuiltinLiveSources,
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

    const handleSaveSource = async () => {
      if (savingRef.current) return;
      const url = buildFullUrl(urlInput);
      if (!url) {
        Toast.show({ type: "error", text1: "请输入视频源地址" });
        return;
      }
      if (!/^https?:\/\/[^\s/]+/i.test(url) && !url.startsWith("builtin://")) {
        Toast.show({ type: "error", text1: "地址格式不正确，请输入 http:// 或 https:// 开头的地址" });
        return;
      }
      savingRef.current = true;
      setSaving(true);
      try {
        if (editingId) {
          await updateLiveSource(editingId, { name: nameInput, url });
          Toast.show({ type: "success", text1: "已更新视频源", text2: url });
        } else {
          await addLiveSource(nameInput, url);
          Toast.show({ type: "success", text1: "已添加视频源", text2: url });
        }
        dismissInputs();
        resetForm();
        setTestResults({});
        markChanged();
      } catch {
        Toast.show({ type: "error", text1: "保存视频源失败，请稍后重试" });
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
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
      <SettingsSection focusable={false}>
        <ThemedText style={[styles.sectionTitle, focusedInput !== null && styles.sectionTitleFocused]}>
          视频源设置（电视 M3U）
        </ThemedText>
        <ThemedText style={styles.hint}>
          管理内置精选源与自定义视频源，为首页「电视」入口指定要加载的源；「ok台」为卡拉OK栏目，使用内置卡拉OK曲库。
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
            <ThemedText style={styles.bindLabel}>ok台 入口</ThemedText>
            <ThemedText style={styles.bindValue}>卡拉OK曲库（内置多源自动维护）</ThemedText>
          </View>
        </View>

        {/* 来源链路与防封说明 */}
        <View style={styles.provenanceBox}>
          <ThemedText style={styles.provenanceTitle}>电视源出处与防限制设计</ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 原始出处：各电视台官方 CDN / 央视网官方接口 vdn.live.cntv.cn（{LIVE_TV_CHANNELS.filter((c) => c.code).length} 个卫视带 pa:// 频道号，静态地址失效时自动向官方接口现取新地址）。
          </ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 中间出处：GitHub 开源项目 1837620622/ck_tv（{CKTV_UPSTREAM.verifiedAt} 快照），其候选清单上游为 iptv-org/iptv 的 cn.m3u。
          </ThemedText>
          <ThemedText style={styles.provenanceText}>
            · 本地保障：内置频道列表随安装包生成（{BUILTIN_TV_M3U_URL}），不依赖 GitHub raw 等远程清单域名；单频道支持多备用线路自动切换。
          </ThemedText>
        </View>

        {/* 已存在的源列表 */}
        <View style={styles.listBlock}>
          <View style={styles.sourceListHeader}>
            <ThemedText style={styles.subTitle}>直播源列表（{liveSources.length}）</ThemedText>
            <StyledButton
              text="恢复内置精选源"
              variant="ghost"
              onPress={async () => {
                const next = await restoreBuiltinLiveSources();
                markChanged();
                Toast.show({
                  type: "success",
                  text1: "已恢复内置精选源",
                  text2: next.bindings.tv ? "已绑定到电视入口" : undefined,
                });
              }}
              style={styles.smallButton}
              textStyle={styles.smallButtonText}
            />
          </View>
          {liveSources.length === 0 ? (
            <ThemedText style={styles.formHint}>当前没有可用直播源，点击上方「恢复内置精选源」即可找回。</ThemedText>
          ) : (
            <ScrollView style={styles.listScroll} nestedScrollEnabled>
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
                        text="绑定 电视"
                        variant="ghost"
                        onPress={() => handleBind("tv", source.id)}
                        style={styles.smallButton}
                        textStyle={styles.smallButtonText}
                      />
                      {!isPresetLiveSourceId(source.id) && source.url !== BUILTIN_TV_M3U_URL ? (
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
            </ScrollView>
          )}
        </View>

        {/* 新增 / 编辑视频源表单 */}
        <View style={styles.formBlock}>
          <View style={styles.formTitleRow}>
            <ThemedText style={styles.subTitle}>{editingId ? "编辑视频源" : "添加视频源"}</ThemedText>
            {/* 遥控器/触屏都可直接跳到名称框，确保「源名称」随时可输入、可编辑 */}
            <StyledButton
              text="输入/修改名称"
              variant="ghost"
              onPress={() => {
                nameInputRef.current?.focus();
              }}
              style={styles.smallButton}
              textStyle={styles.smallButtonText}
            />
          </View>
          <TextInput
            ref={nameInputRef}
            testID="live-source-name-input"
            accessibilityLabel="视频源名称输入框"
            style={[styles.input, focusedInput === "name" && styles.inputFocused]}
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
            autoCorrect={false}
            showSoftInputOnFocus
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => urlInputRef.current?.focus()}
          />
          <TextInput
            ref={urlInputRef}
            testID="live-source-url-input"
            accessibilityLabel="视频源地址输入框"
            style={[styles.input, focusedInput === "url" && styles.inputFocused]}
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
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            showSoftInputOnFocus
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
  listScroll: {
    maxHeight: Platform.isTV ? 240 : 220,
  },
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
    marginBottom: 8,
  },
  input: {
    height: 46,
    borderWidth: 1,
    borderColor: "#444",
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 14,
    backgroundColor: "#2a2a2c",
    color: "white",
    marginBottom: 8,
  },
  formHint: {
    fontSize: 11,
    color: "#9BA1A6",
    marginBottom: 8,
  },
  inputFocused: {
    borderColor: Colors.dark.primary,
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
