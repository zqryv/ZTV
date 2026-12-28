/**
 * 设置页 · 应用更新面板（v2.8.1 国内优先重建版）。
 *
 * 与 SettingsSection 视觉规格完全一致：padding 20 / marginBottom 16 / 圆角 12 /
 * 边框 #333，焦点高亮 #007AFF + #007AFF10，全部按钮走 FocusablePressable。
 * 国内更新是默认且唯一的首选链路（自有 Pages update.json + downloads/），
 * 不再需要用户手动切换「国内更新」开关。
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
import { formatUpdateTime, describeCheckResult, describeAutoCheck } from "./updateFormat";

/** 与 SettingsSection.sectionFocused 完全一致的焦点高亮规格 */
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
    downloadStatusText,
    diagnostics,
    checkForUpdate,
    startDownload,
    cancelDownload,
    openBrowserDownload,
    isLatestVersion,
    target,
    inAppInstall,
    assetName,
    error,
    lastCheckTime,
    lastKnownVersion,
    autoCheckEnabled,
    setAutoCheckEnabled,
  } = useUpdateStore();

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

      <FocusablePressable
        focusRing={false}
        focusStyle={SETTINGS_FOCUS_STYLE}
        onFocus={onFocus}
        style={[dyn.toggleRow, autoCheckEnabled && dyn.toggleRowOn]}
        onPress={() => void setAutoCheckEnabled(!autoCheckEnabled)}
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

      <View style={dyn.infoBox}>
        <Row metrics={metrics} label="当前版本" value={`v${shownCurrentVersion}`} />
        <Row metrics={metrics} label="本机构建" value={currentBuildId || "旧版本安装包，无指纹"} muted={!currentBuildId} />
        <Row metrics={metrics} label="当前设备" value={TARGET_LABELS[target]} />
        {updateAvailable && (
          <>
            <View style={dyn.divider} />
            <Row metrics={metrics} label="最新版本" value={`v${shownRemoteVersion}`} highlight />
            {!!remoteBuildId && <Row metrics={metrics} label="最新构建" value={remoteBuildId} />}
            {!!remoteBuiltAt && (
              <Row metrics={metrics} label="构建时间" value={formatUpdateTime(remoteBuiltAt, "未知")} />
            )}
            {!!assetName && <Row metrics={metrics} label="安装包" value={assetName} numberOfLines={1} />}
          </>
        )}
        <View style={dyn.divider} />
        <Row metrics={metrics} label="上次检查" value={formatUpdateTime(lastCheckTime, "尚未检查")} />
        <Row metrics={metrics} label="检查结果" value={statusText.text} tone={statusText.tone} />
      </View>

      {downloading && (
        <View style={dyn.progressBox}>
          <View style={dyn.progressHead}>
            <ThemedText style={dyn.progressLabel} numberOfLines={2}>
              {downloadStatusText || "正在从国内高速节点下载安装包…"}
            </ThemedText>
            <ThemedText style={dyn.progressValue}>{`${downloadProgress}%`}</ThemedText>
          </View>
          <View style={dyn.progressTrack}>
            <View style={[dyn.progressFill, { width: `${Math.max(2, downloadProgress)}%` }]} />
          </View>
        </View>
      )}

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

        {updateAvailable && !downloading && (
          <FocusablePressable
            focusRing={false}
            focusStyle={SETTINGS_FOCUS_STYLE}
            style={[dyn.actionBtn, dyn.actionBtnGhost]}
            onPress={() => void openBrowserDownload()}
            accessibilityLabel="浏览器下载"
          >
            <ThemedText style={dyn.actionBtnGhostText}>浏览器下载</ThemedText>
          </FocusablePressable>
        )}
      </View>

      <ThemedText style={dyn.footHint}>
        国内默认直连自有高速节点，发现新构建可一键更新；若自动检查已关闭，可随时点「立即检查」。
      </ThemedText>
    </ThemedView>
  );
}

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
    knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: "#8B98AA" },
    knobOn: { backgroundColor: Colors.brand.onAccent, alignSelf: "flex-end" },
    toggleState: { fontSize: m.caption, fontWeight: "600", width: 48, textAlign: "right" },
    toggleStateOn: { color: Colors.dark.primary },
    toggleStateOff: { color: Colors.text.disabled },

    infoBox: {
      backgroundColor: "rgba(255,255,255,0.03)",
      borderRadius: m.radiusSm,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    divider: { height: 1, backgroundColor: Colors.surface.divider, marginVertical: 6 },
    progressBox: { gap: 6 },
    progressHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
    progressLabel: { fontSize: m.caption, color: Colors.text.secondary },
    progressValue: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },
    progressTrack: { height: 6, borderRadius: 3, backgroundColor: Colors.surface.overlay, overflow: "hidden" },
    progressFill: { height: "100%", borderRadius: 3, backgroundColor: Colors.brand.accent },
    diagBox: {
      backgroundColor: "rgba(255,255,255,0.03)",
      borderRadius: m.radiusSm,
      padding: 10,
      gap: 3,
    },
    diagTitle: { fontSize: m.caption, color: Colors.text.tertiary, fontWeight: "600" },
    diagLine: { fontSize: Math.max(10, m.caption - 1), color: Colors.text.disabled, lineHeight: m.caption * 1.5 },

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
