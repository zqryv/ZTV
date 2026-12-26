import React, { useEffect } from "react";
import { View, StyleSheet, Platform } from "react-native";
import Toast from "react-native-toast-message";
import { ThemedText } from "../ThemedText";
import { FocusablePressable } from "../FocusablePressable";
import { Colors } from "@/constants/Colors";
import { useVideoCacheStore } from "@/stores/videoCacheStore";
import {
  VIDEO_CACHE_QUOTA_OPTIONS_MB,
  formatQuotaMB,
} from "@/services/videoCache";

/**
 * 视频播放缓存设置区。
 *
 * 对应播放卡顿治理：开启后直链视频（mp4 等）完整缓存到本地、去广告清洗后的
 * 播放列表按集复用，并在观看时后台预取下一集；同时提供容量上限与一键清理。
 * 所有开关 / 配额均为即时生效并持久化，不依赖页面底部「保存设置」。
 */
export function VideoCacheSection() {
  const enabled = useVideoCacheStore((s) => s.enabled);
  const preloadNext = useVideoCacheStore((s) => s.preloadNext);
  const quotaMB = useVideoCacheStore((s) => s.quotaMB);
  const usageMB = useVideoCacheStore((s) => s.usageMB);
  const fileCount = useVideoCacheStore((s) => s.fileCount);
  const hydrate = useVideoCacheStore((s) => s.hydrate);
  const refreshStats = useVideoCacheStore((s) => s.refreshStats);
  const setEnabled = useVideoCacheStore((s) => s.setEnabled);
  const setPreloadNext = useVideoCacheStore((s) => s.setPreloadNext);
  const setQuotaMB = useVideoCacheStore((s) => s.setQuotaMB);
  const clearAll = useVideoCacheStore((s) => s.clearAll);

  useEffect(() => {
    void hydrate();
    void refreshStats();
  }, [hydrate, refreshStats]);

  const toggleEnabled = () => {
    void setEnabled(!enabled);
  };

  const togglePreloadNext = () => {
    void setPreloadNext(!preloadNext);
  };

  const handleClear = async () => {
    await clearAll();
    Toast.show({ type: "success", text1: "已清理视频缓存" });
  };

  const usageText = `${usageMB.toFixed(1)} MB`;
  const quotaText = formatQuotaMB(quotaMB);

  return (
    <View style={styles.sectionContainer}>
      <View style={styles.sectionHeader}>
        <ThemedText style={styles.sectionTitle}>视频播放缓存</ThemedText>
        <View style={styles.badge}>
          <ThemedText style={styles.badgeText}>{`已用 ${usageText}`}</ThemedText>
        </View>
      </View>

      <FocusablePressable
        style={[styles.toggleRow, enabled && styles.toggleRowOn]}
        onPress={toggleEnabled}
        accessibilityRole="switch"
        accessibilityState={{ checked: enabled }}
        accessibilityLabel={`视频播放缓存，当前${enabled ? "已开启" : "已关闭"}`}
      >
        <View style={styles.toggleTextBox}>
          <ThemedText style={styles.toggleTitle}>启用视频缓存</ThemedText>
          <ThemedText style={styles.toggleDesc}>
            已缓存的剧集优先本地播放；去广告清洗结果按集复用，切集无需重新等待
          </ThemedText>
        </View>
        <View style={[styles.track, enabled && styles.trackOn]}>
          <View style={[styles.knob, enabled && styles.knobOn]} />
        </View>
        <ThemedText style={[styles.toggleState, enabled ? styles.toggleStateOn : styles.toggleStateOff]}>
          {enabled ? "已开启" : "已关闭"}
        </ThemedText>
      </FocusablePressable>

      <FocusablePressable
        style={[styles.toggleRow, preloadNext && enabled && styles.toggleRowOn]}
        onPress={togglePreloadNext}
        accessibilityRole="switch"
        accessibilityState={{ checked: preloadNext }}
        accessibilityLabel={`预加载下一集，当前${preloadNext ? "已开启" : "已关闭"}`}
      >
        <View style={styles.toggleTextBox}>
          <ThemedText style={styles.toggleTitle}>预加载下一集</ThemedText>
          <ThemedText style={styles.toggleDesc}>
            观看时后台预取下一集的播放列表；WiFi 下同时缓存下一集直链视频
          </ThemedText>
        </View>
        <View style={[styles.track, preloadNext && styles.trackOn]}>
          <View style={[styles.knob, preloadNext && styles.knobOn]} />
        </View>
        <ThemedText style={[styles.toggleState, preloadNext ? styles.toggleStateOn : styles.toggleStateOff]}>
          {preloadNext ? "已开启" : "已关闭"}
        </ThemedText>
      </FocusablePressable>

      <View style={styles.quotaBlock}>
        <ThemedText style={styles.quotaTitle}>缓存容量上限</ThemedText>
        <View style={styles.quotaRow}>
          {VIDEO_CACHE_QUOTA_OPTIONS_MB.map((option) => {
            const selected = quotaMB === option;
            return (
              <FocusablePressable
                key={option}
                style={[styles.quotaPill, selected && styles.quotaPillOn]}
                onPress={() => void setQuotaMB(option)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`缓存上限 ${formatQuotaMB(option)}`}
              >
                <ThemedText style={[styles.quotaPillText, selected && styles.quotaPillTextOn]}>
                  {formatQuotaMB(option)}
                </ThemedText>
              </FocusablePressable>
            );
          })}
        </View>
      </View>

      <View style={styles.infoBox}>
        <View style={styles.row}>
          <ThemedText style={styles.label}>已缓存</ThemedText>
          <ThemedText style={styles.value}>{`${fileCount} 个视频 · ${usageText}`}</ThemedText>
        </View>
        <View style={styles.row}>
          <ThemedText style={styles.label}>容量上限</ThemedText>
          <ThemedText style={styles.value}>{quotaText}</ThemedText>
        </View>
      </View>

      <FocusablePressable
        style={styles.clearButton}
        onPress={() => void handleClear()}
        accessibilityRole="button"
        accessibilityLabel="清理视频缓存"
      >
        <ThemedText style={styles.clearButtonText}>清理视频缓存</ThemedText>
      </FocusablePressable>

      <ThemedText style={styles.hint}>
        缓存仅保存在本机应用私有目录，超出上限时自动按最久未使用顺序清理；关闭开关不会删除已有文件，可随时一键清理。
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  sectionContainer: {
    marginBottom: 24,
    padding: 16,
    backgroundColor: Platform.select({
      ios: "rgba(255, 255, 255, 0.05)",
      android: "rgba(255, 255, 255, 0.05)",
      default: "transparent",
    }),
    borderRadius: 8,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
    paddingTop: 8,
    gap: 8,
  },
  sectionTitle: {
    fontSize: Platform.isTV ? 24 : 20,
    fontWeight: "bold",
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(0, 230, 168, 0.5)",
    backgroundColor: "rgba(0, 230, 168, 0.12)",
  },
  badgeText: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.brand.accent,
    fontWeight: "600",
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#333",
    marginBottom: 10,
    gap: 10,
  },
  toggleRowOn: {
    borderColor: "rgba(0, 230, 168, 0.45)",
    backgroundColor: "rgba(0, 230, 168, 0.08)",
  },
  toggleTextBox: {
    flex: 1,
    minWidth: 0,
  },
  toggleTitle: {
    fontSize: Platform.isTV ? 18 : 16,
    fontWeight: "700",
    color: Colors.text.primary,
    marginBottom: 4,
  },
  toggleDesc: {
    fontSize: Platform.isTV ? 13 : 12,
    color: Colors.text.tertiary,
    lineHeight: Platform.isTV ? 18 : 17,
  },
  track: {
    width: 44,
    height: 24,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.16)",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  trackOn: {
    backgroundColor: Colors.brand.accent,
  },
  knob: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#fff",
  },
  knobOn: {
    alignSelf: "flex-end",
  },
  toggleState: {
    fontSize: Platform.isTV ? 14 : 12,
    fontWeight: "600",
    minWidth: 44,
    textAlign: "right",
  },
  toggleStateOn: {
    color: Colors.brand.accent,
  },
  toggleStateOff: {
    color: Colors.text.tertiary,
  },
  quotaBlock: {
    marginBottom: 12,
  },
  quotaTitle: {
    fontSize: Platform.isTV ? 16 : 14,
    color: "#999",
    marginBottom: 8,
  },
  quotaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  quotaPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#3A3A3A",
    backgroundColor: "rgba(255, 255, 255, 0.04)",
  },
  quotaPillOn: {
    borderColor: Colors.brand.accent,
    backgroundColor: "rgba(0, 230, 168, 0.16)",
  },
  quotaPillText: {
    fontSize: Platform.isTV ? 15 : 13,
    color: Colors.text.secondary,
    fontWeight: "600",
  },
  quotaPillTextOn: {
    color: Colors.brand.accent,
  },
  infoBox: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: "rgba(255, 255, 255, 0.04)",
    marginBottom: 12,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
    gap: 8,
  },
  label: {
    fontSize: Platform.isTV ? 16 : 14,
    color: "#999",
  },
  value: {
    fontSize: Platform.isTV ? 16 : 14,
    color: Colors.text.secondary,
    textAlign: "right",
    flexShrink: 1,
  },
  clearButton: {
    alignSelf: "flex-start",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(255, 107, 107, 0.55)",
    backgroundColor: "rgba(255, 107, 107, 0.12)",
    marginBottom: 8,
  },
  clearButtonText: {
    fontSize: Platform.isTV ? 16 : 14,
    fontWeight: "700",
    color: "#FF8A8A",
  },
  hint: {
    fontSize: Platform.isTV ? 13 : 12,
    color: Colors.text.tertiary,
    lineHeight: Platform.isTV ? 19 : 17,
    marginTop: 2,
  },
});
