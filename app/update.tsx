/**
 * 独立的「检查更新」页面。
 *
 * 本页可手动检查应用更新、打开更新弹窗（立即更新 / 稍后再说 / 跳过此版本）。
 *
 * 自 2.8.1 起：模块独立更新（模块清单 + 配置资源包）已整体移除，
 * 因此这里不再渲染 ModuleUpdateSection，也不再提供更新通道切换
 * —— 通道选择现在由 updateChannels 按实测可达性自动决定，无需用户干预。
 */
import React, { useCallback } from "react";
import { View, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { FocusablePressable } from "@/components/FocusablePressable";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { Colors } from "@/constants/Colors";
import { APP_DISPLAY_VERSION, TARGET_LABELS, normalizeAppVersion } from "@/constants/UpdateConfig";
import { useUpdateStore } from "@/stores/updateStore";

export default function UpdateScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { deviceType, spacing } = useResponsiveLayout();
  const {
    currentVersion,
    remoteVersion,
    updateAvailable,
    checking,
    error,
    target,
    isLatestVersion,
    checkForUpdate,
    setShowUpdateModal,
    currentBuildId,
    remoteBuildId,
    remoteBuiltAt,
    diagnostics,
    domesticUpdateEnabled,
    setDomesticUpdateEnabled,
  } = useUpdateStore();
  const domesticOn = !!domesticUpdateEnabled;

  useSafeTVEventHandler(useCallback((event: any) => {
    if (event?.eventType === "back") router.back();
  }, [router]));

  const openUpdateDialog = useCallback(() => {
    setShowUpdateModal(true);
  }, [setShowUpdateModal]);

  const content = (
    <ThemedView style={[styles.container, { paddingTop: deviceType === "tv" ? spacing * 2 : insets.top + spacing }]}>
      <View style={styles.card}>
        <ThemedText style={styles.title}>检查更新</ThemedText>
        <ThemedText style={styles.row}>
          {`当前版本：v${normalizeAppVersion(currentVersion) || APP_DISPLAY_VERSION} · 当前设备：${TARGET_LABELS[target]}`}
        </ThemedText>
        {!!remoteVersion && (
          <ThemedText style={styles.row}>{`检测结果：v${normalizeAppVersion(remoteVersion) || APP_DISPLAY_VERSION}${updateAvailable ? "（可更新）" : ""}`}</ThemedText>
        )}
        {/* 构建号：版本号不变时，用户靠它判断远端确实换了新构建 */}
        {!!currentBuildId && (
          <ThemedText style={styles.buildRow}>
            {`本机构建：${currentBuildId.slice(0, 8)}${remoteBuildId && remoteBuildId !== currentBuildId ? ` → 远端 ${remoteBuildId.slice(0, 8)}` : ""}`}
          </ThemedText>
        )}
        {!!remoteBuiltAt && <ThemedText style={styles.buildRow}>{`远端构建时间：${remoteBuiltAt}`}</ThemedText>}
        {isLatestVersion && !!remoteVersion && <ThemedText style={styles.ok}>已是最新版本</ThemedText>}
        {/* 国内更新开关（v2.8.1 第十七轮，参考 v2rayN）：开启后只走自有 Pages 与国内镜像 */}
        <FocusablePressable
          onPress={() => void setDomesticUpdateEnabled?.(!domesticOn)}
          accessibilityRole="switch"
          accessibilityState={{ checked: domesticOn }}
          accessibilityLabel={`国内更新，当前${domesticOn ? "已开启" : "已关闭"}`}
          style={[styles.toggleRow, domesticOn && styles.toggleRowOn]}
          focusStyle={styles.buttonFocused}
        >
          <ThemedText style={styles.toggleTitle}>国内更新</ThemedText>
          <ThemedText style={[styles.toggleState, domesticOn && styles.toggleStateOn]}>
            {domesticOn ? "已开启 · 国内镜像优先" : "已关闭 · 自动选址"}
          </ThemedText>
        </FocusablePressable>
        {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}

        {diagnostics.length > 0 && (
          <View style={styles.diagBox}>
            <ThemedText style={styles.diagTitle}>最近诊断（更新失败时截图反馈可帮助定位）</ThemedText>
            {diagnostics.slice(-8).map((line, index) => (
              <ThemedText key={`${index}-${line}`} style={styles.diagLine} numberOfLines={2}>
                {line}
              </ThemedText>
            ))}
          </View>
        )}

        <View style={styles.actions}>
          <FocusablePressable
            onPress={() => void checkForUpdate(false)}
            disabled={checking}
            accessibilityLabel="检查应用更新"
            style={[styles.button, styles.buttonPrimary]}
            focusStyle={styles.buttonFocused}
            hasTVPreferredFocus
          >
            <ThemedText style={styles.buttonPrimaryText}>
              {checking ? "检查中…" : "检查应用更新"}
            </ThemedText>
          </FocusablePressable>
          <FocusablePressable
            onPress={openUpdateDialog}
            accessibilityLabel="打开更新详情"
            style={styles.button}
            focusStyle={styles.buttonFocused}
          >
            <ThemedText style={styles.buttonText}>打开更新详情</ThemedText>
          </FocusablePressable>
        </View>
      </View>
    </ThemedView>
  );

  if (deviceType === "tv") return content;
  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="检查更新" showBackButton />
      {content}
    </ResponsiveNavigation>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 16,
    gap: 12,
  },
  card: {
    backgroundColor: Colors.surface.raised,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    borderRadius: 12,
    padding: 16,
    gap: 8,
  },
  title: { fontSize: 20, fontWeight: "700", color: Colors.text.primary },
  row: { fontSize: 14, color: Colors.text.secondary },
  buildRow: { fontSize: 12, color: Colors.text.tertiary },
  ok: { fontSize: 14, color: Colors.brand.accent },
  error: { fontSize: 14, color: "#ff6b6b" },
  diagBox: {
    backgroundColor: "rgba(255,255,255,0.03)",
    borderRadius: 8,
    padding: 10,
    gap: 3,
    marginTop: 4,
  },
  diagTitle: { fontSize: 12, color: Colors.text.tertiary, fontWeight: "600" },
  diagLine: { fontSize: 11, color: Colors.text.disabled, lineHeight: 16 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    backgroundColor: Colors.surface.overlay,
  },
  toggleRowOn: { borderColor: "rgba(0,230,168,0.45)", backgroundColor: "rgba(0,230,168,0.08)" },
  toggleTitle: { fontSize: 14, fontWeight: "600", color: Colors.text.primary },
  toggleState: { fontSize: 12, color: Colors.text.tertiary },
  toggleStateOn: { color: Colors.brand.accent },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 },
  button: {
    minHeight: 44,
    paddingHorizontal: 18,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  buttonPrimary: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
  buttonFocused: {
    borderWidth: 2,
    borderColor: Colors.brand.accent,
    backgroundColor: "rgba(0,230,168,0.18)",
    shadowColor: Colors.brand.accent,
    shadowOpacity: 0.7,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 0 },
    elevation: 6,
  },
  buttonText: { fontSize: 14, color: Colors.text.primary },
  buttonPrimaryText: { fontSize: 14, color: Colors.brand.onAccent, fontWeight: "700" },
});
