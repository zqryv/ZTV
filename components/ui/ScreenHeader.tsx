/**
 * 四个主界面（首页 / 电视 / ok台 / 在线音乐）共用的页头。
 *
 * 统一视觉语言：
 *  - 左侧圆角品牌徽标（翡翠绿底 + 深色图标），与在线音乐页页头同款；
 *  - 主标题 22~26px 加粗、副标题 11~13px 低对比度，信息层级一致；
 *  - 右侧操作区为等宽圆形按钮，遥控器聚焦时统一为亮薄荷描边 + 发光。
 */
import React from "react";
import { View, StyleSheet, Pressable, StyleProp, ViewStyle } from "react-native";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { Colors } from "@/constants/Colors";
import { ThemedText } from "@/components/ThemedText";

export interface ScreenHeaderProps {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onBack?: () => void;
  backLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function ScreenHeader({ icon, title, subtitle, right, onBack, backLabel = "返回", style }: ScreenHeaderProps) {
  const { deviceType, spacing } = useResponsiveLayout();
  const isTV = deviceType === "tv";
  const badgeSize = isTV ? 44 : deviceType === "tablet" ? 40 : 36;

  return (
    <View style={[styles.container, { marginBottom: spacing * 0.75 }, style]}>
      <View style={styles.left}>
        {onBack ? (
          <Pressable
            focusable
            onPress={onBack}
            accessibilityLabel={backLabel}
            style={({ focused }) => [styles.backButton, focused && styles.backButtonFocused]}
          >
            <ThemedText style={styles.backText}>‹</ThemedText>
          </Pressable>
        ) : null}
        <View
          style={[
            styles.badge,
            { width: badgeSize, height: badgeSize, borderRadius: Math.round(badgeSize * 0.3) },
          ]}
        >
          {icon}
        </View>
        <View style={styles.titleWrap}>
          <ThemedText
            numberOfLines={1}
            style={[styles.title, { fontSize: isTV ? 26 : deviceType === "tablet" ? 24 : 22 }]}
          >
            {title}
          </ThemedText>
          {subtitle ? (
            <ThemedText style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </ThemedText>
          ) : null}
        </View>
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  left: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  badge: {
    backgroundColor: Colors.brand.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  titleWrap: {
    flexShrink: 1,
    minWidth: 0,
  },
  title: {
    fontWeight: "800",
    color: Colors.text.primary,
    letterSpacing: 0.2,
  },
  subtitle: {
    fontSize: 12,
    color: Colors.text.tertiary,
    marginTop: 2,
  },
  right: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  backButtonFocused: {
    borderWidth: 3,
    borderColor: "#9CFFE4",
    backgroundColor: "rgba(0,230,168,0.24)",
  },
  backText: {
    fontSize: 26,
    lineHeight: 28,
    fontWeight: "700",
    color: Colors.text.primary,
    marginTop: -2,
  },
});

export default ScreenHeader;
