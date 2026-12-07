import React from "react";
import { View, StyleSheet, Platform } from "react-native";
import { ThemedText } from "../ThemedText";
import { useResponsiveLayout, FoldState } from "@/hooks/useResponsiveLayout";
import { DeviceUtils } from "@/utils/DeviceUtils";
import { DeviceProfile, getAndroidApiLevel } from "@/constants/DeviceProfiles";
import { Colors } from "@/constants/Colors";

const FOLD_LABELS: Record<FoldState, string> = {
  single: "单屏",
  folded: "已折叠",
  unfolded: "已展开",
  fullyUnfolded: "完全展开",
};

/** 设备与显示信息：让用户直观看到鸿蒙 / 折叠屏 / 电视形态已生效 */
export function DeviceInfoSection() {
  const {
    deviceForm,
    foldState,
    screenWidth,
    screenHeight,
    columns,
    isHarmonyOS,
    isHarmonyOSNext,
    isSetTopBox,
  } = useResponsiveLayout();

  const os = String((Platform as any)?.OS ?? "unknown");
  const systemLabel = isHarmonyOSNext
    ? "HarmonyOS NEXT（原生）"
    : isHarmonyOS
      ? "HarmonyOS（Android 兼容层）"
      : os === "android"
        ? "Android"
        : os === "ios"
          ? "iOS / iPadOS"
          : os === "web"
            ? "Web / 桌面容器"
            : os;

  const form = deviceForm ?? DeviceUtils.getDeviceForm();
  const fold = foldState ?? "single";
  // 已登记机型档案：命中时才展示机型专属行，其余设备完全不受影响
  const legacyProfile = DeviceProfile.get();
  const apiLevel = getAndroidApiLevel();

  return (
    <View style={styles.sectionContainer}>
      <ThemedText style={styles.sectionTitle}>设备与显示</ThemedText>
      {legacyProfile ? (
        <View style={styles.row}>
          <ThemedText style={styles.label}>机型</ThemedText>
          <ThemedText style={styles.value}>{legacyProfile.displayName}</ThemedText>
        </View>
      ) : null}
      <View style={styles.row}>
        <ThemedText style={styles.label}>设备形态</ThemedText>
        <ThemedText style={styles.value}>{DeviceUtils.getFormLabel(form)}</ThemedText>
      </View>
      <View style={styles.row}>
        <ThemedText style={styles.label}>折叠状态</ThemedText>
        <ThemedText style={styles.value}>{FOLD_LABELS[fold]}</ThemedText>
      </View>
      <View style={styles.row}>
        <ThemedText style={styles.label}>屏幕尺寸</ThemedText>
        <ThemedText style={styles.value}>{Math.round(screenWidth)} × {Math.round(screenHeight)}</ThemedText>
      </View>
      <View style={styles.row}>
        <ThemedText style={styles.label}>布局列数</ThemedText>
        <ThemedText style={styles.value}>{columns}</ThemedText>
      </View>
      <View style={styles.row}>
        <ThemedText style={styles.label}>操作系统</ThemedText>
        <ThemedText style={styles.value}>{systemLabel}</ThemedText>
      </View>
      {apiLevel > 0 ? (
        <View style={styles.row}>
          <ThemedText style={styles.label}>系统 API</ThemedText>
          <ThemedText style={styles.value}>
            {apiLevel}
            {apiLevel < 21 ? `（低于最低要求 21）` : ""}
          </ThemedText>
        </View>
      ) : null}
      <ThemedText style={styles.hint}>
        {legacyProfile?.unsupportedRuntime
          ? `${legacyProfile.displayName} 为 Android 4.0.4 设备，低于本应用运行要求（Android 5.0 / API 21）。`
          : isSetTopBox
            ? "机顶盒模式：大字体、大卡片、遥控器焦点导航已启用"
            : isHarmonyOSNext
              ? "鸿蒙原生模式：已在鸿蒙 App 内以原生方式运行"
              : isHarmonyOS
                ? "鸿蒙兼容模式：可直接安装 Android 版应用，界面已适配折叠形态"
                : "界面自动适配手机 / 折叠屏 / 平板 / 电视 / 机顶盒"}
      </ThemedText>
      {legacyProfile?.unsupportedRuntime ? (
        <ThemedText style={styles.warn}>
          建议改用电脑浏览器或手机访问网页版，或在支持 Android 5.0 及以上的设备上安装。
        </ThemedText>
      ) : null}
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
  sectionTitle: {
    fontSize: Platform.isTV ? 24 : 20,
    fontWeight: "bold",
    marginBottom: 16,
    paddingTop: 8,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
    gap: 8,
  },
  label: { fontSize: Platform.isTV ? 18 : 16, color: "#999" },
  value: {
    fontSize: Platform.isTV ? 18 : 16,
    color: Colors.text.secondary,
    textAlign: "right",
    flexShrink: 1,
  },
  hint: {
    fontSize: Platform.isTV ? 14 : 12,
    color: Colors.brand.accent,
    lineHeight: Platform.isTV ? 21 : 18,
    marginTop: 4,
  },
  warn: {
    fontSize: Platform.isTV ? 14 : 12,
    color: "#F5A524",
    lineHeight: Platform.isTV ? 21 : 18,
    marginTop: 6,
  },
});
