import React, { useState } from "react";
import { StyleSheet, Pressable, Platform } from "react-native";
import { ThemedView } from "@/components/ThemedView";
import { Colors } from "@/constants/Colors";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";

interface SettingsSectionProps {
  children: React.ReactNode;
  onFocus?: () => void;
  onBlur?: () => void;
  onPress?: () => void;
  focusable?: boolean;
}

export const SettingsSection: React.FC<SettingsSectionProps> = ({ children, onFocus, onBlur, onPress, focusable = false }) => {
  const [isFocused, setIsFocused] = useState(false);
  const deviceType = useResponsiveLayout().deviceType;

  const handleFocus = () => {
    setIsFocused(true);
    onFocus?.();
  };

  const handleBlur = () => {
    setIsFocused(false);
    onBlur?.();
  };

  const handlePress = () => {
    onPress?.();
  }

  if (!focusable) {
    // 非焦点区块仅不作为独立 Pressable 参与焦点链；不给容器显式加 focusable={false} /
    // accessible={false} / tabIndex={-1}，否则 Android TV 会连带削弱内部输入框与
    // 「添加源 / 选择此源」按钮的可达性（早期版本交互回归根因之一）。
    return <ThemedView style={styles.section}>{children}</ThemedView>;
  }

  // 与初始版本一致：外层 Pressable 正常参与 TV / Web 焦点链，
  // 使 APIConfigSection 的 onFocus / onPress 与遥控器 select 进入输入框的路径生效。
  return (
    <ThemedView style={[styles.section, isFocused && styles.sectionFocused]}>
      <Pressable
        android_ripple={Platform.isTV||deviceType !=='tv'? {color:'transparent'}:{color:Colors.dark.link}}
        style={styles.sectionPressable}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onPress={handlePress}
      >
        {children}
      </Pressable>
    </ThemedView>
  );
};

const styles = StyleSheet.create({
  section: {
    padding: 20,
    marginBottom: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#333",
  },
  sectionFocused: {
    borderColor: Colors.dark.primary,
    backgroundColor: "rgba(0, 230, 168, 0.10)",
  },
  sectionPressable: {
    width: "100%",
  },
});
