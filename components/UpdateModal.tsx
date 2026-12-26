/**
 * 检查更新弹窗：所有选项统一使用 FocusablePressable，
 * 遥控器方向键 / OK 可明确聚焦选中，焦点态为翡翠绿高亮。
 * 更新通道底层能力（updateService / updateChannels / UpdateConfig）保持不变。
 */
import React from "react";
import { Modal, View, StyleSheet, Platform, ScrollView } from "react-native";
import { useUpdateStore } from "../stores/updateStore";
import { Colors } from "../constants/Colors";
import { APP_DISPLAY_VERSION, TARGET_LABELS, normalizeAppVersion } from "../constants/UpdateConfig";
import { formatDeltaBytes } from "../services/updateDelta";
import { formatEta, formatSpeed } from "../services/updateDiagnostics";
import { FocusablePressable } from "./FocusablePressable";
import { ThemedText } from "./ThemedText";

export function UpdateModal() {
  const {
    showUpdateModal,
    currentVersion,
    remoteVersion,
    downloading,
    downloadProgress,
    downloadSpeedBps,
    downloadEtaSeconds,
    downloadSourceHost,
    downloadStage,
    downloadStatusText,
    downloadActiveSources,
    downloadReceivedBytes,
    downloadTotalBytes,
    error,
    setShowUpdateModal,
    startDownload,
    installUpdate,
    rollbackUpdate,
    openReleasePage,
    openBrowserDownload,
    skipThisVersion,
    cancelDownload,
    inAppInstall,
    target,
    releaseNotes,
    downloadedPath,
    currentBuildId,
    remoteBuildId,
    assetSize,
    assetSha256,
    deltaInfo,
    cancelled,
    diagnostics,
    rollbackAvailable,
    domesticUpdateEnabled,
    setDomesticUpdateEnabled,
  } = useUpdateStore();
  const domesticOn = !!domesticUpdateEnabled;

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
    if (hasPartialOrError) {
      return downloadProgress > 0 ? `继续下载（${downloadProgress}%）` : "重试下载";
    }
    return "立即更新";
  };

  // 版本号展示强制归一为核心版本号（任何情况下界面只显示 2.8.1）
  const shownCurrentVersion = normalizeAppVersion(currentVersion) || APP_DISPLAY_VERSION;
  const shownRemoteVersion = normalizeAppVersion(remoteVersion) || APP_DISPLAY_VERSION;

  /** 安装包体积与已下载体积，用于给出「已下多少 / 总共多少」的明确预期 */
  const effectiveTotal = downloadTotalBytes > 0 ? downloadTotalBytes : assetSize;
  const sizeText = effectiveTotal > 0 ? `${(effectiveTotal / 1048576).toFixed(1)} MB` : "";
  const receivedText =
    downloadReceivedBytes > 0 ? `${(downloadReceivedBytes / 1048576).toFixed(1)} MB` : "";

  /** 下载阶段文案：区分准备线路 / 并行下载 / 自动重试换线 / 拼装校验 */
  const stageText =
    downloadStage === "preparing"
      ? downloadStatusText || "正在选择下载线路…"
      : downloadStage === "retrying"
        ? downloadStatusText || "网络波动，正在自动换线续传…"
        : downloadStage === "verifying"
          ? downloadStatusText || "下载完成，正在校验安装包…"
          : downloadStatusText || "正在多源并行下载";

  /** 速度 / 剩余时间 / 当前源 / 可用线路数，拼成状态信息 */
  const speedParts: string[] = [];
  if (downloading && downloadStage !== "verifying" && downloadSpeedBps > 0) {
    speedParts.push(`速度 ${formatSpeed(downloadSpeedBps)}`);
  }
  if (downloading && downloadStage !== "verifying" && downloadEtaSeconds > 0) {
    speedParts.push(`剩余约 ${formatEta(downloadEtaSeconds)}`);
  }
  if (downloading && downloadSourceHost) speedParts.push(`当前源 ${downloadSourceHost}`);
  if (downloading && downloadStage !== "verifying" && downloadActiveSources > 0) {
    speedParts.push(`候选线路 ${downloadActiveSources} 条`);
  }
  const speedText = speedParts.join(" · ");

  return (
    <Modal visible={showUpdateModal} transparent animationType="fade" onRequestClose={handleLater}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          <ThemedText style={styles.title}>发现新版本</ThemedText>

          <View style={styles.versionInfo}>
            <ThemedText style={styles.versionText}>当前版本: v{shownCurrentVersion}</ThemedText>
            <ThemedText style={styles.arrow}>→</ThemedText>
            <ThemedText style={[styles.versionText, styles.newVersion]}>新版本: v{shownRemoteVersion}</ThemedText>
          </View>

          {/* 版本号一致但构建指纹不同（代码/数据已更新）时，明确告知用户原因 */}
          {remoteBuildId && remoteBuildId !== currentBuildId && shownRemoteVersion === shownCurrentVersion && (
            <ThemedText style={styles.targetText}>
              版本号未变，但内容已更新（构建 {remoteBuildId.slice(0, 8)}）
            </ThemedText>
          )}

          <ThemedText style={styles.targetText}>
            当前设备：{TARGET_LABELS[target]}
            {!inAppInstall ? " · 请在浏览器中下载对应安装包" : ""}
          </ThemedText>

          {/* 「国内更新」开关（v2.8.1 第十七轮，参考 v2rayN）：下载前可切换国内优先通道 */}
          {inAppInstall && !downloading && !downloadedPath && (
            <FocusablePressable
              onPress={() => void setDomesticUpdateEnabled?.(!domesticOn)}
              accessibilityRole="switch"
              accessibilityState={{ checked: domesticOn }}
              accessibilityLabel={`国内更新，当前${domesticOn ? "已开启" : "已关闭"}`}
              style={[styles.domesticRow, domesticOn && styles.domesticRowOn]}
              focusStyle={styles.buttonFocused}
            >
              <ThemedText style={styles.domesticTitle}>国内更新</ThemedText>
              <ThemedText style={[styles.domesticState, domesticOn && styles.domesticStateOn]}>
                {domesticOn ? "已开启 · 国内镜像优先" : "已关闭 · 自动选址"}
              </ThemedText>
            </FocusablePressable>
          )}

          {/* v2.8.1：版本号一致时说明将走增量更新，只下载变化的分块 */}
          {inAppInstall && shownRemoteVersion === shownCurrentVersion && !downloadedPath && (
            <ThemedText style={styles.deltaText}>
              版本号一致：优先增量更新，只下载并替换发生变化的分块（首次建立本地基包时为整包下载，之后自动复用未变分块）。
            </ThemedText>
          )}

          {/* v3：展示安装包 SHA-256 指纹，下载与安装前都会强制校验 */}
          {inAppInstall && !!assetSha256 && !downloadedPath && (
            <ThemedText style={styles.targetText}>
              {`安装包校验：SHA-256 ${assetSha256.slice(0, 12)}…`}
            </ThemedText>
          )}

          {!!releaseNotes && (
            <ScrollView style={styles.notesBox} nestedScrollEnabled>
              <ThemedText style={styles.notesText} numberOfLines={6}>{releaseNotes}</ThemedText>
            </ScrollView>
          )}

          {downloading && inAppInstall && (
            <View style={styles.progressContainer}>
              <ThemedText style={styles.stageText}>{stageText}</ThemedText>
              <View style={styles.progressBar}>
                <View style={[styles.progressFill, { width: `${downloadProgress}%` }]} />
              </View>
              <ThemedText style={styles.progressText}>
                {downloadProgress}%
                {sizeText
                  ? receivedText
                    ? ` · 已下 ${receivedText} / 共 ${sizeText}`
                    : ` · 共 ${sizeText}`
                  : ""}
              </ThemedText>
              {!!speedText && <ThemedText style={styles.speedText}>{speedText}</ThemedText>}
              {/*
                可取消很重要：慢速网络下 70MB 可能要下很久，用户想放弃却只能杀掉 App。
                取消后已下分块保留，下次续传。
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

          {error && (
            <View style={styles.errorBox}>
              <ThemedText style={styles.errorTitle}>失败原因</ThemedText>
              <ThemedText style={styles.errorText}>{error}</ThemedText>
            </View>
          )}

          {/* 失败时给出明确的下一步与已执行过的自动回退措施 */}
          {!!error && inAppInstall && !downloading && (
            <ThemedText style={styles.hintText}>
              已自动回退与保护：已切换自有 Pages、官方接口与国内加速镜像多源分块下载，单块失败自动换源并最多续传 3 轮、整包再续传 2 轮（续传前自动清理瞬断冷却）；已下载分块不会清空，旧安装包不会被覆盖，安装前必须通过 SHA-256 校验。可点「继续/重试下载」接着下，或开启「国内更新」/ 点「加速直链下载」交给浏览器直接下载。
            </ThemedText>
          )}

          {rollbackAvailable && !downloading && (
            <ThemedText style={styles.hintText}>
              已保留更新前的可用安装包，如安装异常可点击下方「回滚到上一版本」（版本号不变，覆盖安装即可）。
            </ThemedText>
          )}

          {/* 诊断日志：把「试过哪些源、各因何失败」摊开给用户看 */}
          {!!error && diagnostics.length > 0 && !downloading && (
            <View style={styles.diagBox}>
              <ThemedText style={styles.diagTitle}>最近诊断</ThemedText>
              {diagnostics.slice(-4).map((line, index) => (
                <ThemedText key={`${index}-${line}`} style={styles.diagLine} numberOfLines={2}>
                  {line}
                </ThemedText>
              ))}
            </View>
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
              <>
                <FocusablePressable
                  onPress={() => void openBrowserDownload()}
                  accessibilityLabel="加速直链下载"
                  style={styles.button}
                  focusStyle={styles.buttonFocused}
                >
                  <ThemedText style={styles.buttonText}>加速直链下载</ThemedText>
                </FocusablePressable>
                <FocusablePressable
                  onPress={() => void openReleasePage()}
                  accessibilityLabel="浏览器打开发布页"
                  style={styles.button}
                  focusStyle={styles.buttonFocused}
                >
                  <ThemedText style={styles.buttonText}>打开发布页</ThemedText>
                </FocusablePressable>
              </>
            )}

            {/* 新包安装失败且保留了上一版本时，提供一键回滚 */}
            {!downloading && ( !!error || !!downloadedPath ) && rollbackAvailable && (
              <FocusablePressable
                onPress={() => void rollbackUpdate()}
                accessibilityLabel="回滚到上一版本"
                style={styles.button}
                focusStyle={styles.buttonFocused}
              >
                <ThemedText style={styles.buttonText}>回滚到上一版本</ThemedText>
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
  domesticRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    backgroundColor: Colors.surface.overlay,
  },
  domesticRowOn: {
    borderColor: "rgba(0,230,168,0.45)",
    backgroundColor: "rgba(0,230,168,0.08)",
  },
  domesticTitle: { fontSize: 13, fontWeight: "600", color: Colors.text.primary },
  domesticState: { fontSize: 12, color: Colors.text.tertiary },
  domesticStateOn: { color: Colors.brand.accent },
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
  stageText: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.text.secondary,
    textAlign: "center",
    marginBottom: 6,
  },
  speedText: {
    fontSize: Platform.isTV ? 13 : 11,
    color: Colors.text.tertiary,
    textAlign: "center",
    marginTop: 6,
  },
  diagBox: {
    width: "100%",
    backgroundColor: "rgba(255,255,255,0.04)",
    borderRadius: 8,
    padding: 8,
    marginBottom: 12,
    gap: 2,
  },
  diagTitle: {
    fontSize: Platform.isTV ? 12 : 10,
    color: Colors.text.tertiary,
    marginBottom: 2,
  },
  diagLine: {
    fontSize: Platform.isTV ? 11 : 9,
    color: Colors.text.disabled,
    lineHeight: Platform.isTV ? 16 : 13,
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
  errorBox: {
    borderWidth: 1,
    borderColor: "rgba(255,68,68,0.45)",
    backgroundColor: "rgba(255,68,68,0.10)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  errorTitle: {
    fontSize: Platform.isTV ? 12 : 10,
    fontWeight: "800",
    color: "#FF8A8A",
    marginBottom: 3,
  },
  errorText: {
    fontSize: Platform.isTV ? 16 : 14,
    color: "#ff6b6b",
    textAlign: "left",
    lineHeight: Platform.isTV ? 22 : 19,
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
