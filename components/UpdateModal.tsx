/**
 * 检查更新弹窗：所有选项统一使用 FocusablePressable，
 * 遥控器方向键 / OK 可明确聚焦选中，焦点态为翡翠绿高亮。
 * 更新通道底层能力（updateService / updateChannels / UpdateConfig）保持不变。
 */
import React from "react";
import { Modal, View, StyleSheet, Platform, ScrollView } from "react-native";
import { useUpdateStore } from "../stores/updateStore";
import { Colors } from "../constants/Colors";
import { TARGET_LABELS } from "../constants/UpdateConfig";
import { formatDeltaBytes } from "../services/updateDelta";
import { FocusablePressable } from "./FocusablePressable";
import { ThemedText } from "./ThemedText";

export function UpdateModal() {
  const {
    showUpdateModal,
    currentVersion,
    remoteVersion,
    downloading,
    downloadProgress,
    error,
    setShowUpdateModal,
    startDownload,
    installUpdate,
    openReleasePage,
    skipThisVersion,
    cancelDownload,
    inAppInstall,
    target,
    releaseNotes,
    downloadedPath,
    currentBuildId,
    remoteBuildId,
    assetSize,
    deltaInfo,
    cancelled,
  } = useUpdateStore();

  async function handleUpdate() {
    // 鸿蒙 NEXT / iOS / 桌面端无法直接安装 APK，统一打开下载页面
    if (!inAppInstall) {
      await openReleasePage();
      return;
    }
    if (!downloading && !downloadedPath) {
      await startDownload();
    } else if (downloadedPath) {
      await installUpdate();
    }
  }

  function handleLater() {
    setShowUpdateModal(false);
  }

  async function handleSkip() {
    await skipThisVersion();
  }

  /**
   * 按钮文案要能反映当前处境：
   *  - 失败过 / 取消过但还有已下分块时，显示「继续下载」——
   *    让用户知道点下去是接着下，而不是从 0 重来；
   *  - 纯失败（没有可用分块）才显示「重试下载」。
   */
  const hasPartialOrError = (!!error || !!cancelled) && !downloadedPath;
  const getButtonText = () => {
    if (!inAppInstall) return "前往下载页面";
    if (downloading) return `下载中 ${downloadProgress}%`;
    if (downloadedPath) return "立即安装";
    if (cancelled) return `继续下载${downloadProgress > 0 ? `（${downloadProgress}%）` : ""}`;
    if (hasPartialOrError) return "重试下载";
    return "立即更新";
  };

  /** 安装包体积，用于在弹窗里给出「还要下多少」的预期 */
  const sizeText = assetSize > 0 ? `${(assetSize / 1048576).toFixed(1)} MB` : "";

  return (
    <Modal visible={showUpdateModal} transparent animationType="fade" onRequestClose={handleLater}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          <ThemedText style={styles.title}>发现新版本</ThemedText>

          <View style={styles.versionInfo}>
            <ThemedText style={styles.versionText}>当前版本: v{currentVersion}</ThemedText>
            <ThemedText style={styles.arrow}>→</ThemedText>
            <ThemedText style={[styles.versionText, styles.newVersion]}>新版本: v{remoteVersion}</ThemedText>
          </View>

          {/* 版本号一致但构建指纹不同（代码/数据已更新）时，明确告知用户原因 */}
          {remoteBuildId && remoteBuildId !== currentBuildId && remoteVersion === currentVersion && (
            <ThemedText style={styles.targetText}>
              版本号未变，但内容已更新（构建 {remoteBuildId.slice(0, 8)}）
            </ThemedText>
          )}

          <ThemedText style={styles.targetText}>
            当前设备：{TARGET_LABELS[target]}
            {!inAppInstall ? " · 请在浏览器中下载对应安装包" : ""}
          </ThemedText>

          {/* v2.8.1：版本号一致时说明将走增量更新，只下载变化的分块 */}
          {inAppInstall && remoteVersion === currentVersion && !downloadedPath && (
            <ThemedText style={styles.deltaText}>
              版本号一致：优先增量更新，只下载并替换发生变化的分块（首次建立本地基包时为整包下载，之后自动复用未变分块）。
            </ThemedText>
          )}

          {!!releaseNotes && (
            <ScrollView style={styles.notesBox} nestedScrollEnabled>
              <ThemedText style={styles.notesText} numberOfLines={6}>{releaseNotes}</ThemedText>
            </ScrollView>
          )}

          {downloading && inAppInstall && (
            <View style={styles.progressContainer}>
              <View style={styles.progressBar}>
                <View style={[styles.progressFill, { width: `${downloadProgress}%` }]} />
              </View>
              <ThemedText style={styles.progressText}>
                {downloadProgress}%
                {sizeText ? ` · 共 ${sizeText}` : ""}
              </ThemedText>
              {/*
                可取消很重要：国内镜像 75KB/s 时 70MB 要下十几分钟，
                用户想放弃却只能杀掉 App。取消后已下分块保留，下次续传。
              */}
              <FocusablePressable
                onPress={cancelDownload}
                accessibilityLabel="取消下载"
                style={styles.cancelButton}
                focusStyle={styles.buttonFocused}
              >
                <ThemedText style={styles.cancelText}>取消下载（已下载部分会保留）</ThemedText>
              </FocusablePressable>
            </View>
          )}

          {/* 增量下载完成后告知实际节省的流量 */}
          {!!downloadedPath && !!deltaInfo && (
            <ThemedText style={styles.deltaText}>
              {deltaInfo.reusedBytes > 0
                ? `增量更新完成：复用 ${deltaInfo.reusedChunks}/${deltaInfo.totalChunks} 个未变分块，仅下载 ${formatDeltaBytes(deltaInfo.downloadedBytes)}（安装包共 ${formatDeltaBytes(deltaInfo.totalBytes)}）。`
                : `下载完成：共 ${formatDeltaBytes(deltaInfo.totalBytes)}。`}
            </ThemedText>
          )}

          {error && <ThemedText style={styles.errorText}>{error}</ThemedText>}

          {/* 失败时给出明确的下一步，而不是只显示红字 */}
          {!!error && inAppInstall && !downloading && (
            <ThemedText style={styles.hintText}>
              已自动尝试国内加速镜像并分块续传：换源不会清空已下载分块，失败的分块会自动换源补下。可点「重试下载」继续；若仍失败，请用下方「浏览器下载」。
            </ThemedText>
          )}

          {/* 用户主动取消后，明确告知进度没丢，避免误以为白下了 */}
          {cancelled && !error && !downloading && !downloadedPath && (
            <ThemedText style={styles.hintText}>
              {downloadProgress > 0
                ? `已暂停（${downloadProgress}%），已下载的分块已保留，点上方按钮接着下。`
                : "已暂停下载，随时可以重新开始。"}
            </ThemedText>
          )}

          <View style={styles.buttonContainer}>
            {/*
              下载中只保留「取消下载」这一个动作（进度区里已经给了）。
              旧实现在下载中仍渲染「浏览器下载 / 稍后再说 / 跳过此版本」，
              四个按钮在 500 宽的弹窗里叠加，遥控器焦点会在它们之间乱跳，
              看起来就像「更新过程中断、按钮失灵」。
            */}
            {!(downloading && inAppInstall) && (
              <FocusablePressable
                onPress={() => void handleUpdate()}
                accessibilityLabel={getButtonText()}
                style={[styles.button, styles.buttonPrimary]}
                focusStyle={styles.buttonFocused}
                hasTVPreferredFocus
              >
                <ThemedText style={[styles.buttonText, styles.buttonPrimaryText]}>
                  {getButtonText()}
                </ThemedText>
              </FocusablePressable>
            )}

            {!downloading && inAppInstall && (
              <FocusablePressable
                onPress={() => void openReleasePage()}
                accessibilityLabel="浏览器下载"
                style={styles.button}
                focusStyle={styles.buttonFocused}
              >
                <ThemedText style={styles.buttonText}>浏览器下载</ThemedText>
              </FocusablePressable>
            )}

            {!downloading && !downloadedPath && (
              <>
                <FocusablePressable
                  onPress={handleLater}
                  accessibilityLabel="稍后再说"
                  style={styles.button}
                  focusStyle={styles.buttonFocused}
                >
                  <ThemedText style={styles.buttonText}>稍后再说</ThemedText>
                </FocusablePressable>
                <FocusablePressable
                  onPress={() => void handleSkip()}
                  accessibilityLabel="跳过此版本"
                  style={styles.button}
                  focusStyle={styles.buttonFocused}
                >
                  <ThemedText style={styles.buttonText}>跳过此版本</ThemedText>
                </FocusablePressable>
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.7)",
    justifyContent: "center",
    alignItems: "center",
  },
  container: {
    backgroundColor: Colors.dark.background,
    borderRadius: 12,
    padding: 24,
    width: Platform.isTV ? 500 : "90%",
    maxWidth: 500,
    alignItems: "center",
  },
  title: {
    fontSize: Platform.isTV ? 28 : 24,
    fontWeight: "bold",
    color: Colors.dark.text,
    marginBottom: 20,
    paddingTop: 12,
  },
  versionInfo: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
    flexWrap: "wrap",
    justifyContent: "center",
  },
  versionText: {
    fontSize: Platform.isTV ? 18 : 16,
    color: Colors.dark.text,
  },
  newVersion: {
    color: Colors.dark.primary || "#00E6A8",
    fontWeight: "bold",
  },
  arrow: {
    fontSize: Platform.isTV ? 20 : 18,
    color: Colors.dark.text,
    marginHorizontal: 12,
  },
  targetText: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.text.tertiary,
    textAlign: "center",
    marginBottom: 12,
  },
  notesBox: {
    maxHeight: 120,
    width: "100%",
    backgroundColor: "rgba(0,230,168,0.07)",
    borderRadius: 8,
    padding: 10,
    marginBottom: 14,
  },
  notesText: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.text.secondary,
    lineHeight: Platform.isTV ? 21 : 18,
  },
  progressContainer: {
    width: "100%",
    marginBottom: 20,
  },
  progressBar: {
    height: 6,
    backgroundColor: Colors.dark.border,
    borderRadius: 3,
    overflow: "hidden",
    marginBottom: 8,
  },
  progressFill: {
    height: "100%",
    backgroundColor: Colors.dark.primary || "#00E6A8",
  },
  progressText: {
    fontSize: Platform.isTV ? 16 : 14,
    color: Colors.dark.text,
    textAlign: "center",
  },
  errorText: {
    fontSize: Platform.isTV ? 16 : 14,
    color: "#ff4444",
    marginBottom: 8,
    textAlign: "center",
  },
  deltaText: {
    fontSize: Platform.isTV ? 13 : 11,
    color: Colors.brand.accent,
    marginBottom: 12,
    textAlign: "center",
    lineHeight: Platform.isTV ? 19 : 16,
  },
  hintText: {
    fontSize: Platform.isTV ? 13 : 11,
    color: Colors.text.tertiary,
    marginBottom: 14,
    textAlign: "center",
    lineHeight: Platform.isTV ? 19 : 16,
  },
  cancelButton: {
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    alignSelf: "center",
  },
  cancelText: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.text.secondary,
  },
  buttonContainer: {
    width: "100%",
    gap: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  button: {
    width: "80%",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  buttonPrimary: {
    backgroundColor: Colors.brand.accent,
    borderColor: Colors.brand.accent,
  },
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
  buttonText: {
    fontSize: Platform.isTV ? 18 : 16,
    fontWeight: "600",
    color: "#fff",
    textAlign: "center",
  },
  buttonPrimaryText: {
    color: Colors.brand.onAccent,
  },
});
