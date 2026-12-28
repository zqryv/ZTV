/**
 * 发现新版本时的更新弹窗（v2.8.1 国内优先重建版）。
 * 一键从国内高速节点下载并安装；失败可切换浏览器下载。
 */
import React from "react";
import { Modal, View, StyleSheet, ActivityIndicator } from "react-native";
import { ThemedText } from "./ThemedText";
import { ThemedView } from "./ThemedView";
import { FocusablePressable } from "./FocusablePressable";
import { useUpdateStore } from "@/stores/updateStore";
import { APP_DISPLAY_VERSION, normalizeAppVersion } from "@/constants/UpdateConfig";
import { Colors } from "@/constants/Colors";

const FOCUS_STYLE = {
  borderWidth: 2,
  borderColor: Colors.dark.primary,
  backgroundColor: "#007AFF22",
};

export function UpdateModal() {
  const {
    showUpdateModal,
    updateAvailable,
    remoteVersion,
    currentVersion,
    remoteBuildId,
    releaseNotes,
    downloading,
    downloadProgress,
    downloadStatusText,
    error,
    diagnostics,
    startDownload,
    cancelDownload,
    openBrowserDownload,
    skipThisVersion,
  } = useUpdateStore();

  const version = normalizeAppVersion(remoteVersion) || APP_DISPLAY_VERSION;
  const current = normalizeAppVersion(currentVersion) || APP_DISPLAY_VERSION;

  return (
    <Modal visible={!!showUpdateModal && !!updateAvailable} transparent animationType="fade">
      <View style={styles.overlay}>
        <ThemedView style={styles.card}>
          <ThemedText style={styles.title}>发现新版本 v{version}</ThemedText>
          <ThemedText style={styles.subtitle}>
            {`当前 v${current} → v${version}${remoteBuildId ? ` · 构建 ${String(remoteBuildId).slice(0, 8)}` : ""}`}
          </ThemedText>
          <ThemedText style={styles.hint}>
            国内直连自有高速节点，一键下载并安装，无需访问 GitHub。
          </ThemedText>

          {!!releaseNotes && <ThemedText style={styles.notes} numberOfLines={5}>{releaseNotes}</ThemedText>}

          {downloading && (
            <View style={styles.progressBox}>
              <ThemedText style={styles.progressLabel} numberOfLines={2}>
                {downloadStatusText || `正在下载 v${version}…`}
              </ThemedText>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.max(2, downloadProgress || 0)}%` }]} />
              </View>
              <ThemedText style={styles.progressValue}>{`${downloadProgress || 0}%`}</ThemedText>
            </View>
          )}

          {!!error && <ThemedText style={styles.error}>失败原因：{String(error)}</ThemedText>}
          {!!error && Array.isArray(diagnostics) && diagnostics.length > 0 && (
            <ThemedText style={styles.diag} numberOfLines={2}>
              {String(diagnostics[diagnostics.length - 1])}
            </ThemedText>
          )}

          <View style={styles.actions}>
            {!downloading ? (
              <FocusablePressable
                style={[styles.button, styles.primary]}
                focusStyle={FOCUS_STYLE}
                hasTVPreferredFocus
                onPress={() => void startDownload()}
                accessibilityLabel="立即更新"
              >
                <ThemedText style={styles.primaryText}>立即更新</ThemedText>
              </FocusablePressable>
            ) : (
              <FocusablePressable
                style={styles.button}
                focusStyle={FOCUS_STYLE}
                onPress={cancelDownload}
                accessibilityLabel="取消下载"
              >
                <ActivityIndicator color={Colors.brand.accent} size="small" />
                <ThemedText style={styles.buttonText}>取消</ThemedText>
              </FocusablePressable>
            )}

            <FocusablePressable
              style={styles.button}
              focusStyle={FOCUS_STYLE}
              onPress={() => void openBrowserDownload()}
              accessibilityLabel="加速直链下载"
            >
              <ThemedText style={styles.buttonText}>加速直链下载</ThemedText>
            </FocusablePressable>

            <FocusablePressable
              style={styles.button}
              focusStyle={FOCUS_STYLE}
              onPress={() => void skipThisVersion()}
              accessibilityLabel="稍后再说"
            >
              <ThemedText style={styles.buttonText}>稍后再说</ThemedText>
            </FocusablePressable>
          </View>
        </ThemedView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 520,
    padding: 24,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#333",
    backgroundColor: "#1c1c1e",
    gap: 10,
  },
  title: { fontSize: 20, fontWeight: "700", color: "#fff" },
  subtitle: { fontSize: 13, color: "#aab4c4" },
  hint: { fontSize: 13, color: Colors.brand.accent, lineHeight: 19 },
  notes: { fontSize: 12, color: "#c8d0dc", lineHeight: 18 },
  progressBox: { gap: 6, marginVertical: 4 },
  progressLabel: { fontSize: 12, color: "#c8d0dc" },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: "#333", overflow: "hidden" },
  progressFill: { height: "100%", backgroundColor: Colors.brand.accent },
  progressValue: { fontSize: 12, color: Colors.brand.accent, fontWeight: "700" },
  error: { fontSize: 12, color: "#FF6B6B" },
  diag: { fontSize: 11, color: "#8b98aa" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 6 },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#333",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  primary: { backgroundColor: Colors.dark.primary, borderColor: Colors.dark.primary },
  primaryText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  buttonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
});
