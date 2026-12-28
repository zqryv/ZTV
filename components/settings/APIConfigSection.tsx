import React, { useState, useRef, useImperativeHandle, forwardRef } from "react";
import { View, TextInput, StyleSheet, Animated, Platform } from "react-native";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { ThemedText } from "@/components/ThemedText";
import { SettingsSection } from "./SettingsSection";
import { useSettingsStore } from "@/stores/settingsStore";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { useButtonAnimation } from "@/hooks/useAnimation";
import { Colors } from "@/constants/Colors";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";

interface APIConfigSectionProps {
  onChanged: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onPress?: () => void;
  hideDescription?: boolean;
}

export interface APIConfigSectionRef {
  setInputValue: (value: string) => void;
}

export const APIConfigSection = forwardRef<APIConfigSectionRef, APIConfigSectionProps>(
  ({ onChanged, onFocus, onBlur, onPress, hideDescription = false }, ref) => {
    const { apiBaseUrl, setApiBaseUrl, remoteInputEnabled } = useSettingsStore();
    const { serverUrl } = useRemoteControlStore();
    const [isInputFocused, setIsInputFocused] = useState(false);
    const [isSectionFocused, setIsSectionFocused] = useState(false);
    const inputRef = useRef<TextInput>(null);
    const inputAnimationStyle = useButtonAnimation(isSectionFocused, 1.01);
    const deviceType = useResponsiveLayout().deviceType;

    // 全新设置：默认预填 https:// 作为输入框初始值（来自 SettingsManager / settingsStore），
    // 但不做强制前缀回写 —— 输入框直接绑定 apiBaseUrl，用户可自由删除、改写为 http:// 或留空。
    // 保存时 normalizeApiBaseUrl 按 IP / 端口 / 域名自动补齐协议，并把仅剩 https:// 视为未配置。
    const isFreshSetting = apiBaseUrl.trim() === "https://" || apiBaseUrl.trim() === "";
    const handleUrlChange = (url: string) => {
      setApiBaseUrl(url);
      onChanged();
    };

    useImperativeHandle(ref, () => ({
      setInputValue: (value: string) => {
        setApiBaseUrl(value);
        onChanged();
      },
    }));

    const sectionFocusedRef = useRef(false);

    const handleSectionFocus = () => {
      sectionFocusedRef.current = true;
      setIsSectionFocused(true);
      onFocus?.();
    };

    const handleSectionBlur = () => {
      sectionFocusedRef.current = false;
      setIsSectionFocused(false);
      onBlur?.();
    };

    // TV 遥控器事件处理：用 ref 读取聚焦状态，保持 handler 引用稳定。
    // 否则聚焦态一变就会解绑 / 重绑监听，首次按 OK 可能仍由旧闭包（false）处理而丢失。
    const handleTVEvent = React.useCallback((event: any) => {
      if (sectionFocusedRef.current && event.eventType === "select") {
        inputRef.current?.focus();
      }
    }, []);

    const handlePress = () => {
      inputRef.current?.focus();
      onPress?.();
    }

    useSafeTVEventHandler(handleTVEvent);

    return (
      <SettingsSection focusable onFocus={handleSectionFocus} onBlur={handleSectionBlur}
        {...Platform.isTV || deviceType !== 'tv' ? undefined : { onPress: handlePress }}
      >
        <View style={styles.inputContainer}>
          <View style={styles.titleContainer}>
            <ThemedText style={styles.sectionTitle}>API 地址</ThemedText>
            {!hideDescription && isFreshSetting ? (
              <ThemedText style={styles.subtitle}>全新设置 · 填入完整服务器地址后点「保存设置」生效</ThemedText>
            ) : !hideDescription && remoteInputEnabled && serverUrl ? (
              <ThemedText style={styles.subtitle}>用手机访问 {serverUrl}，可远程输入</ThemedText>
            ) : null}
          </View>
          <Animated.View style={inputAnimationStyle}>
            <TextInput
              ref={inputRef}
              style={[styles.input, isInputFocused && styles.inputFocused]}
              value={apiBaseUrl}
              onChangeText={handleUrlChange}
              placeholder="输入服务器地址（如 https://example.com 或 192.168.1.5:3000）"
              placeholderTextColor="#888"
              autoCapitalize="none"
              autoCorrect={false}
              onFocus={() => {
                setIsInputFocused(true);
                // 仅在获得焦点时把光标移动到文本末尾，不把 selection 做成受控 prop ——
                // 受控 selection 会在每次按键后随 onSelectionChange 回写，导致遥控器 /
                // Android TV 输入时光标反复被拉回、字符吞掉甚至焦点锁死在输入框。
                const end = apiBaseUrl.length;
                setTimeout(() => {
                  inputRef.current?.setNativeProps({ selection: { start: end, end: end } });
                }, 0);
              }}
              onBlur={() => setIsInputFocused(false)}
            />
          </Animated.View>
        </View>
      </SettingsSection>
    );
  }
);

APIConfigSection.displayName = "APIConfigSection";

const styles = StyleSheet.create({
  titleContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginRight: 12,
  },
  subtitle: {
    fontSize: 12,
    color: "#888",
    fontStyle: "italic",
  },
  inputContainer: {
    marginBottom: 12,
  },
  label: {
    fontSize: 16,
    marginBottom: 8,
    color: "#ccc",
  },
  input: {
    height: 50,
    borderWidth: 2,
    borderRadius: 8,
    paddingHorizontal: 15,
    fontSize: 16,
    backgroundColor: "#3a3a3c",
    color: "white",
    borderColor: "transparent",
  },
  inputFocused: {
    borderColor: Colors.dark.primary,
    shadowColor: Colors.dark.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 10,
    elevation: 5,
  },
});
