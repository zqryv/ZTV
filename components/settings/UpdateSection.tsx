/**
 * 设置页 · 应用更新面板（v2.8.1 重做）。
 *
 * ── 为什么要重做 ──────────────────────────────────────────────────────────
 * 更新链路（版本竞速、构建指纹、分块续传下载）在更新引擎中已经具备，
 * 但**用户看不到入口**：这个面板从来没有被挂进 `app/settings.tsx`，
 * 而且「自动检查更新」是一条写死的常量 `UPDATE_CONFIG.AUTO_CHECK = true`，
 * 既没有状态行也没有开关。结果就是「功能有实现、体验上等于没有」。
 *
 * ── 这一版做到四件事 ──────────────────────────────────────────────────────
 *  1) **入口可见**：挂进设置页（`app/settings.tsx` 的 rawSections），
 *     与「接口配置 / 直播源 / 设备信息」同级，无需去首页找刷新图标；
 *  2) **状态可见**：当前版本、本机构建指纹、远端版本 / 构建 / 构建时间、
 *     上次检查时间、本次检查结果，一行一项讲清楚；
 *  3) **开关可用**：`FocusablePressable` 实现的自动检查开关，
 *     开 / 关态文案与配色都不同，遥控器焦点环清晰，改动立即持久化；
 *  4) **动作可达**：立即检查、立即更新（应用内）/ 前往下载页面（外部），
 *     下载时把进度与取消做在同一行，长按也不用翻页。
 *
 * TV 端特别注意：整个面板全部走 `FocusablePressable`。旧实现用裸
 * `StyledButton` + 手写 `Platform.isTV` 描边，遥控器聚焦时没有明确高亮，
 * 与搜索 / 音乐 / 收音机三页的焦点规则不一致。
 */
import React, { useMemo } from "react";
import { View, StyleSheet, ActivityIndicator } from "react-native";
import { ThemedText } from "../ThemedText";
import { ThemedView } from "../ThemedView";
import { FocusablePressable } from "../FocusablePressable";
import { useUpdateStore } from "@/stores/updateStore";
import { APP_DISPLAY_VERSION, TARGET_LABELS, UPDATE_CONFIG, normalizeAppVersion } from "@/constants/UpdateConfig";
import { Colors } from "@/constants/Colors";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { formatEta, formatSpeed } from "@/services/updateDiagnostics";
import { formatUpdateTime, describeCheckResult, describeAutoCheck, describeDomesticUpdate } from "./updateFormat";

/** 与 SettingsSection.sectionFocused 完全一致的焦点高亮规格（OrionTV 蓝色主题） */
const SETTINGS_FOCUS_STYLE = {
  borderColor: Colors.dark.primary,
  backgroundColor: "#007AFF10",
  shadowColor: Colors.dark.primary,
  shadowOffset: { width: 0, height: 0 },
  shadowOpacity: 0.8,
  shadowRadius: 10,
  elevation: 5,
};

export function UpdateSection({ onFocus }: { onFocus?: () => void } = {}) {
  const {
    currentVersion,
    currentBuildId,
    remoteVersion,
    remoteBuildId,
    remoteBuiltAt,
    updateAvailable,
    downloading,
    checking,
    downloadProgress,
    downloadSpeedBps,
    downloadEtaSeconds,
    downloadSourceHost,
    downloadStage,
    downloadStatusText,
    downloadActiveSources,
    downloadReceivedBytes,
    downloadTotalBytes,
    diagnostics,
    checkForUpdate,
    startDownload,
    cancelDownload,
    openReleasePage,
    isLatestVersion,
    target,
    inAppInstall,
    assetName,
    releaseNotes,
    error,
    lastCheckTime,
    lastKnownVersion,
    autoCheckEnabled,
    setAutoCheckEnabled,
    domesticUpdateEnabled,
    setDomesticUpdateEnabled,
  } = useUpdateStore();
  const domesticOn = !!domesticUpdateEnabled;

  const responsive = useResponsiveLayout();
  const metrics = useCompactLayout();
  const dyn = useMemo(
    () => createStyles(metrics, responsive.deviceType === "mobile"),
    [metrics, responsive.deviceType],
  );

  const shownCurrentVersion = normalizeAppVersion(currentVersion) || APP_DISPLAY_VERSION;
  const shownRemoteVersion =
    normalizeAppVersion(remoteVersion || lastKnownVersion) || shownCurrentVersion;

  const statusText = describeCheckResult({
    checking,
    error,
    updateAvailable,
    isLatestVersion,
    remoteVersion: shownRemoteVersion,
  });

  const toggleAutoCheck = () => {
    void setAutoCheckEnabled(!autoCheckEnabled);
  };

  const toggleDomestic = () => {
    void setDomesticUpdateEnabled?.(!domesticOn);
  };

  return (
    <ThemedView style={dyn.sectionContainer}>
      <View style={dyn.sectionHeader}>
        <ThemedText style={dyn.sectionTitle}>应用更新</ThemedText>
        <View style={[dyn.badge, updateAvailable ? dyn.badgeNew : dyn.badgeOk]}>
          <ThemedText style={[dyn.badgeText, updateAvailable ? dyn.badgeTextNew : dyn.badgeTextOk]}>
            {updateAvailable ? `可更新 v${shownRemoteVersion}` : `v${shownCurrentVersion}`}
          </ThemedText>
        </View>
      </View>

      {/* ── 自动检查开关（本版核心新增） ───────────────────────────────── */}
      <FocusablePressable
        focusRing={false}
        focusStyle={SETTINGS_FOCUS_STYLE}
        onFocus={onFocus}
        style={[dyn.toggleRow, autoCheckEnabled && dyn.toggleRowOn]}
        onPress={toggleAutoCheck}
        accessibilityRole="switch"
        accessibilityState={{ checked: autoCheckEnabled }}
        accessibilityLabel={`自动检查更新，当前${autoCheckEnabled ? "已开启" : "已关闭"}`}
      >
        <View style={dyn.toggleTextBox}>
          <ThemedText style={dyn.toggleTitle}>自动检查更新</ThemedText>
          <ThemedText style={dyn.toggleDesc}>
            {describeAutoCheck(autoCheckEnabled, UPDATE_CONFIG.CHECK_INTERVAL)}
          </ThemedText>
        </View>
        <View style={[dyn.track, autoCheckEnabled && dyn.trackOn]}>
          <View style={[dyn.knob, autoCheckEnabled && dyn.knobOn]} />
        </View>
        <ThemedText style={[dyn.toggleState, autoCheckEnabled ? dyn.toggleStateOn : dyn.toggleStateOff]}>
          {autoCheckEnabled ? "已开启" : "已关闭"}
        </ThemedText>
      </FocusablePressable>

      {/* ── 国内更新开关（参考 v2rayN：开启后下载明显提速） ─────────────── */}
      <FocusablePressable
        focusRing={false}
        focusStyle={SETTINGS_FOCUS_STYLE}
        style={[dyn.toggleRow, domesticOn && dyn.toggleRowOn]}
        onPress={toggleDomestic}
        accessibilityRole="switch"
        accessibilityState={{ checked: domesticOn }}
        accessibilityLabel={`国内更新，当前${domesticOn ? "已开启" : "已关闭"}`}
      >
        <View style={dyn.toggleTextBox}>
          <ThemedText style={dyn.toggleTitle}>国内更新</ThemedText>
          <ThemedText style={dyn.toggleDesc}>{describeDomesticUpdate(domesticOn)}</ThemedText>
        </View>
        <View style={[dyn.track, domesticOn && dyn.trackOn]}>
          <View style={[dyn.knob, domesticOn && dyn.knobOn]} />
        </View>
        <ThemedText style={[dyn.toggleState, domesticOn ? dyn.toggleStateOn : dyn.toggleStateOff]}>
          {domesticOn ? "已开启" : "已关闭"}
        </ThemedText>
      </FocusablePressable>

      {/* ── 版本 / 构建信息 ───────────────────────────────────────────── */}
      <View style={dyn.infoBox}>
        <Row metrics={metrics} label="当前版本" value={`v${shownCurrentVersion}`} />
        <Row metrics={metrics} label="本机构建" value={currentBuildId || "旧版本安装包，无指纹"} muted={!currentBuildId} />
        <Row metrics={metrics} label="当前设备" value={TARGET_LABELS[target]} />

        {updateAvailable && (
          <>
            <View style={dyn.divider} />
            <Row
              metrics={metrics}
              label="最新版本"
              value={`v${shownRemoteVersion}`}
              highlight
            />
            {!!remoteBuildId && (
              <Row metrics={metrics} label="最新构建" value={remoteBuildId} />
            )}
            {!!remoteBuiltAt && (
              <Row metrics={metrics} label="构建时间" value={formatUpdateTime(remoteBuiltAt, "未知")} />
            )}
            {!!assetName && (
              <Row metrics={metrics} label="安装包" value={assetName} numberOfLines={1} />
            )}
          </>
        )}

        <View style={dyn.divider} />
        <Row metrics={metrics} label="上次检查" value={formatUpdateTime(lastCheckTime, "尚未检查")} />
        <Row
          metrics={metrics}
          label="检查结果"
          value={statusText.text}
          tone={statusText.tone}
        />
      </View>

      {!!releaseNotes && updateAvailable && (
        <View style={dyn.notesBox}>
          <ThemedText style={dyn.notesTitle}>更新说明</ThemedText>
          <ThemedText style={dyn.notesText} numberOfLines={5}>
            {releaseNotes}
          </ThemedText>
        </View>
      )}

      {downloading && (
        <View style={dyn.progressBox}>
          <View style={dyn.progressHead}>
            <ThemedText style={dyn.progressLabel} numberOfLines={2}>
              {downloadStatusText ||
                (downloadStage === "preparing"
                  ? "正在选择下载线路…"
                  : downloadStage === "retrying"
                    ? "网络波动，正在自动换线续传…"
                    : downloadStage === "verifying"
                      ? "正在校验安装包…"
                      : "正在多源并行下载安装包")}
            </ThemedText>
            <ThemedText style={dyn.progressValue}>{`${downloadProgress}%`}</ThemedText>
          </View>
          <View style={dyn.progressTrack}>
            <View style={[dyn.progressFill, { width: `${Math.max(2, downloadProgress)}%` }]} />
          </View>
          {(downloadSpeedBps > 0 || downloadEtaSeconds > 0 || !!downloadSourceHost || downloadTotalBytes > 0) && (
            <ThemedText style={dyn.progressMeta}>
              {[
                downloadTotalBytes > 0
                  ? `${(Math.max(0, downloadReceivedBytes) / 1048576).toFixed(1)}/${(downloadTotalBytes / 1048576).toFixed(1)} MB`
                  : "",
                downloadStage !== "verifying" && downloadSpeedBps > 0 ? formatSpeed(downloadSpeedBps) : "",
                downloadStage !== "verifying" && downloadEtaSeconds > 0
                  ? `剩余约 ${formatEta(downloadEtaSeconds)}`
                  : "",
                downloadSourceHost ? `源 ${downloadSourceHost}` : "",
                downloadStage !== "verifying" && downloadActiveSources > 0
                  ? `线路 ${downloadActiveSources} 条`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </ThemedText>
          )}
        </View>
      )}

      {/* 诊断日志：失败时展示最近几条，便于用户反馈与定位 */}
      {!!error && diagnostics.length > 0 && !downloading && (
        <View style={dyn.diagBox}>
          <ThemedText style={dyn.diagTitle}>最近诊断</ThemedText>
          {diagnostics.slice(-4).map((line, index) => (
            <ThemedText key={`${index}-${line}`} style={dyn.diagLine} numberOfLines={2}>
              {line}
            </ThemedText>
          ))}
        </View>
      )}

      {/* ── 操作区 ───────────────────────────────────────────────────── */}
      <View style={dyn.actions}>
        <FocusablePressable
          focusRing={false}
          focusStyle={SETTINGS_FOCUS_STYLE}
          style={[dyn.actionBtn, dyn.actionBtnGhost, (checking || downloading) && dyn.actionBtnDisabled]}
          onPress={() => void checkForUpdate(false)}
          disabled={checking || downloading}
          accessibilityLabel="立即检查更新"
        >
          {checking ? (
            <ActivityIndicator color={Colors.brand.accent} size="small" />
          ) : (
            <ThemedText style={dyn.actionBtnGhostText}>立即检查</ThemedText>
          )}
        </FocusablePressable>

        {updateAvailable && !downloading && (
          <FocusablePressable
            focusRing={false}
            focusStyle={SETTINGS_FOCUS_STYLE}
            style={[dyn.actionBtn, dyn.actionBtnPrimary]}
            onPress={() => void startDownload()}
            accessibilityLabel={inAppInstall ? "立即更新并安装" : "前往下载页面"}
          >
            <ThemedText style={dyn.actionBtnPrimaryText}>
              {inAppInstall ? "立即更新" : "前往下载页面"}
            </ThemedText>
          </FocusablePressable>
        )}

        {downloading && (
          <FocusablePressable
            focusRing={false}
            focusStyle={SETTINGS_FOCUS_STYLE}
            style={[dyn.actionBtn, dyn.actionBtnGhost]}
            onPress={cancelDownload}
            accessibilityLabel="取消下载"
          >
            <ThemedText style={dyn.actionBtnGhostText}>取消下载</ThemedText>
          </FocusablePressable>
        )}

        {updateAvailable && !inAppInstall && (
          <FocusablePressable
            focusRing={false}
            focusStyle={SETTINGS_FOCUS_STYLE}
            style={[dyn.actionBtn, dyn.actionBtnGhost]}
            onPress={() => void openReleasePage()}
            accessibilityLabel="在浏览器中打开发布页"
          >
            <ThemedText style={dyn.actionBtnGhostText}>浏览器打开</ThemedText>
          </FocusablePressable>
        )}
      </View>

      <ThemedText style={dyn.footHint}>
        {autoCheckEnabled
          ? "发现新版本会弹窗提示，可在弹窗中一键更新；本页也可随时手动检查。"
          : "自动检查已关闭，仅在你点击「立即检查」时才访问更新服务器。"}
      </ThemedText>
    </ThemedView>
  );
}

/** 信息行：label 左、value 右，按 tone 上色 */
function Row({
  metrics,
  label,
  value,
  highlight,
  muted,
  tone,
  numberOfLines = 2,
}: {
  metrics: CompactMetrics;
  label: string;
  value: string;
  highlight?: boolean;
  muted?: boolean;
  tone?: "ok" | "warn" | "error" | "normal";
  numberOfLines?: number;
}) {
  const toneStyle =
    tone === "ok"
      ? { color: Colors.brand.accent }
      : tone === "error"
        ? { color: "#FF6B6B" }
        : tone === "warn"
          ? { color: "#FFB86B" }
          : null;
  return (
    <View style={rowStyles.row}>
      <ThemedText style={[rowStyles.label, { fontSize: metrics.caption + 1 }]}>{label}</ThemedText>
      <ThemedText
        style={[
          rowStyles.value,
          { fontSize: metrics.caption + 1 },
          highlight && rowStyles.valueHighlight,
          muted && rowStyles.valueMuted,
          toneStyle,
        ]}
        numberOfLines={numberOfLines}
      >
        {value}
      </ThemedText>
    </View>
  );
}

const rowStyles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 3 },
  label: { color: Colors.text.tertiary, flexShrink: 0 },
  value: { color: Colors.text.secondary, flex: 1, textAlign: "right" },
  valueHighlight: { color: Colors.brand.accent, fontWeight: "700" },
  valueMuted: { color: Colors.text.disabled },
});

const createStyles = (m: CompactMetrics, isMobile: boolean) => {
  const rowGap = m.gapSm;
  return StyleSheet.create({
    // 与 SettingsSection（API 设置所在卡片）完全一致的容器规格，保证设置页两项视觉统一
    sectionContainer: {
      padding: 20,
      marginBottom: 16,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: "#333",
      gap: rowGap,
    },
    sectionHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: rowGap,
    },
    sectionTitle: { fontSize: 16, fontWeight: "bold", color: Colors.text.primary },

    badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
    badgeOk: { backgroundColor: "#007AFF20" },
    badgeNew: { backgroundColor: "rgba(255,184,107,0.16)" },
    badgeText: { fontSize: m.caption, fontWeight: "600" },
    badgeTextOk: { color: Colors.dark.primary },
    badgeTextNew: { color: "#FFB86B" },

    // 开关行
    toggleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: m.radiusSm + 2,
      borderWidth: 1,
      borderColor: "#333",
      backgroundColor: "rgba(255,255,255,0.03)",
      minHeight: Math.max(m.minTouchTarget, 48),
    },
    toggleRowOn: { borderColor: Colors.dark.primary, backgroundColor: "#007AFF10" },
    toggleTextBox: { flex: 1, gap: 2, minWidth: 0 },
    toggleTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    toggleDesc: { fontSize: m.caption, color: Colors.text.tertiary },
    track: {
      width: 46,
      height: 26,
      borderRadius: 13,
      backgroundColor: Colors.surface.border,
      padding: 3,
      justifyContent: "center",
    },
    trackOn: { backgroundColor: Colors.dark.primary },
    knob: {
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: "#8B98AA",
    },
    knobOn: { backgroundColor: Colors.brand.onAccent, alignSelf: "flex-end" },
    toggleState: { fontSize: m.caption, fontWeight: "600", width: 48, textAlign: "right" },
    toggleStateOn: { color: Colors.dark.primary },
    toggleStateOff: { color: Colors.text.disabled },

    // 信息区
    infoBox: {
      backgroundColor: "rgba(255,255,255,0.03)",
      borderRadius: m.radiusSm,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    divider: { height: 1, backgroundColor: Colors.surface.divider, marginVertical: 6 },

    notesBox: {
      backgroundColor: "rgba(0,230,168,0.07)",
      borderRadius: m.radiusSm,
      padding: 10,
    },
    notesTitle: { color: Colors.brand.accent, fontSize: m.caption + 1, fontWeight: "600", marginBottom: 4 },
    notesText: { color: Colors.text.secondary, fontSize: m.caption, lineHeight: m.caption * 1.6 },

    // 下载进度
    progressBox: { gap: 6 },
    progressHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
    progressLabel: { fontSize: m.caption, color: Colors.text.secondary },
    progressValue: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },
    progressTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: Colors.surface.overlay,
      overflow: "hidden",
    },
    progressFill: { height: "100%", borderRadius: 3, backgroundColor: Colors.brand.accent },
    progressMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    diagBox: {
      backgroundColor: "rgba(255,255,255,0.03)",
      borderRadius: m.radiusSm,
      padding: 10,
      gap: 3,
    },
    diagTitle: { fontSize: m.caption, color: Colors.text.tertiary, fontWeight: "600" },
    diagLine: { fontSize: Math.max(10, m.caption - 1), color: Colors.text.disabled, lineHeight: m.caption * 1.5 },

    // 操作按钮
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
      marginTop: 2,
      justifyContent: isMobile ? "center" : "flex-start",
    },
    actionBtn: {
      minHeight: Math.max(m.minTouchTarget, 44),
      paddingHorizontal: 18,
      borderRadius: m.radiusSm + 2,
      alignItems: "center",
      justifyContent: "center",
      flexGrow: isMobile ? 1 : 0,
      flexBasis: isMobile ? "45%" : "auto",
    },
    actionBtnPrimary: { backgroundColor: Colors.dark.primary },
    actionBtnPrimaryText: { color: "#ffffff", fontSize: m.body, fontWeight: "700" },
    actionBtnGhost: {
      borderWidth: 1,
      borderColor: "#333",
      backgroundColor: "rgba(255,255,255,0.03)",
    },
    actionBtnGhostText: { color: Colors.text.primary, fontSize: m.body, fontWeight: "600" },
    actionBtnDisabled: { opacity: 0.5 },

    footHint: { fontSize: m.caption, color: Colors.text.disabled, lineHeight: m.caption * 1.6 },
  });
};
