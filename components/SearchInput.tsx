/**
 * 统一可聚焦搜索输入框（v2.8.1 · K歌电视输入兼容修复）。
 *
 * 关键约束：
 *  - TextInput 外层**不得**使用 Pressable 包裹：在 Android TV 上 Pressable 与
 *    TextInput 同时可聚焦，遥控器 OK 触发父容器 focus() 后焦点会被焦点引擎
 *    归位到 Pressable，导致输入框无法进入编辑态、字符全部被吞。
 *    现在外层只做视觉容器（View），TextInput 直接暴露给焦点引擎。
 *  - 电视端额外提供「唤出键盘」按钮，调用 activate() 显式 focus() 到
 *    TextInput，并采用 SearchScreen 已验证的 blur → 延迟 focus → 二次补偿
 *    策略，兼容 Android TV / 手机 / Web 输入法。
 *  - `showSoftInputOnFocus` 必须保留，否则遥控器自带输入法也调不出来；
 *    不使用受控 selection，保证拼音 / 语音 / 远程输入可自由替换文本。
 */
import React, { useRef, useState } from "react";
import {
  View,
  TextInput,
  TouchableOpacity,
  Pressable,
  Text,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
} from "react-native";
import { Keyboard, Search, X } from "lucide-react-native";
import { Colors } from "@/constants/Colors";
import { useCompactLayout } from "@/utils/DesignTokens";

export interface SearchInputProps {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit?: () => void;
  onClear?: () => void;
  onFocusChange?: (focused: boolean) => void;
  placeholder?: string;
  inputRef?: React.RefObject<TextInput>;
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
  autoFocus?: boolean;
  /** 是否显示遥控器 OK 提示（默认跟随大屏） */
  showRemoteHint?: boolean;
  /** 是否显示「唤出键盘」直达按钮（默认跟随大屏） */
  showKeyboardButton?: boolean;
  /** 紧凑高度：电视 / 投影仪上避免搜索框过高把结果区挤到屏幕外 */
  dense?: boolean;
  testID?: string;
}

export function SearchInput({
  value,
  onChangeText,
  onSubmit,
  onClear,
  onFocusChange,
  placeholder = "输入关键词",
  inputRef,
  style,
  inputStyle,
  autoFocus = false,
  showRemoteHint,
  showKeyboardButton,
  dense = false,
  testID = "search-input",
}: SearchInputProps) {
  const fallbackRef = useRef<TextInput>(null);
  const ref = inputRef ?? fallbackRef;
  const [focused, setFocused] = useState(false);
  const focusedRef = useRef(false);
  const metrics = useCompactLayout();
  const isTVLike = metrics.isTVLike;

  const setFocus = (next: boolean) => {
    focusedRef.current = next;
    setFocused(next);
    onFocusChange?.(next);
  };

  /**
   * 显式唤出输入法：先 blur 再延迟 focus。
   * Android 上 TextInput 仍持有焦点时直接 focus() 是 no-op，软键盘不会重新弹出；
   * 先失焦同步给原生，再延迟聚焦并补一次兜底，保证遥控器 / 触屏都能持续输入。
   */
  const activate = () => {
    const input = ref.current;
    if (!input) return;
    try {
      input.blur();
    } catch {
      /* 未挂载 / 不支持 blur 时忽略 */
    }
    setTimeout(() => {
      try {
        ref.current?.focus();
      } catch {
        /* 输入框已卸载 */
      }
    }, 40);
    setTimeout(() => {
      if (focusedRef.current) return;
      try {
        ref.current?.focus();
      } catch {
        /* 输入框已卸载 */
      }
    }, 220);
  };

  const hintVisible = showRemoteHint ?? isTVLike;
  // 常驻「唤出键盘」入口：电视端用于进入编辑态，手机端用于失焦后重新唤起输入法
  const keyboardButtonVisible = showKeyboardButton ?? true;

  return (
    <View style={[styles.row, style]}>
      <View
        style={[
          styles.inputContainer,
          {
            minHeight: dense
              ? Math.max(42, Math.round(metrics.minTouchTarget * 0.82))
              : metrics.minTouchTarget,
            borderColor: focused ? Colors.brand.accent : Colors.surface.border,
            borderWidth: focused ? metrics.focusBorderWidth : 1,
            backgroundColor: focused ? "rgba(0,230,168,0.10)" : Colors.surface.overlay,
            borderRadius: metrics.radiusSm,
            paddingHorizontal: Math.round(metrics.gapSm + (dense ? 2 : 4)),
          },
        ]}
      >
        <Search size={metrics.body + 4} color={Colors.brand.accent} />
        <TextInput
          ref={ref}
          testID={testID}
          style={[styles.input, { fontSize: metrics.body, color: Colors.text.primary }, inputStyle]}
          placeholder={placeholder}
          placeholderTextColor="#888"
          value={value}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmit}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          blurOnSubmit={false}
          editable
          focusable
          showSoftInputOnFocus
          autoFocus={autoFocus}
          accessibilityLabel={placeholder}
        />
      </View>
      {value.length > 0 && onClear && (
        <TouchableOpacity
          onPress={onClear}
          accessibilityLabel="清空输入"
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={[
            styles.clearButton,
            {
              minWidth: metrics.minTouchTarget,
              minHeight: metrics.minTouchTarget,
              borderRadius: metrics.radiusSm,
            },
          ]}
        >
          <X size={metrics.body} color={Colors.text.tertiary} />
        </TouchableOpacity>
      )}
      {keyboardButtonVisible && (
        <Pressable
          testID={`${testID}-keyboard-button`}
          focusable
          onPress={activate}
          accessibilityLabel="唤出键盘"
          style={({ focused: btnFocused }) => [
            styles.keyboardButton,
            {
              minWidth: metrics.minTouchTarget,
              minHeight: metrics.minTouchTarget,
              borderRadius: metrics.radiusSm,
              borderColor: btnFocused ? Colors.brand.accent : Colors.surface.border,
              borderWidth: btnFocused ? metrics.focusBorderWidth : 1,
            },
          ]}
        >
          <Keyboard size={metrics.body} color={Colors.brand.accent} />
        </Pressable>
      )}
      {hintVisible && (
        <View style={styles.remoteHint}>
          <Text style={{ fontSize: metrics.caption, color: Colors.text.tertiary }} numberOfLines={1}>
            按 OK 输入
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  inputContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: "100%",
  },
  remoteHint: { paddingHorizontal: 4 },
  clearButton: { alignItems: "center", justifyContent: "center" },
  keyboardButton: { alignItems: "center", justifyContent: "center" },
});
