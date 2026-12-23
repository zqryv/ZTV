/**
 * 统一可聚焦搜索输入框（v2.8.0 简化）。
 *
 * v2.8.0 移除了自绘屏幕键盘，输入统一走系统 / 遥控器自带键盘，
 * 因此这里不再需要 `composing`（拼音组合串）与 `onActivate`（通知页面展开键盘）
 * 两个只为自绘键盘服务的入口。
 *
 * 保留的关键约束：
 *  - 输入框外层是 Pressable，点按 / 遥控器 OK 都会显式 `focus()` 到 TextInput。
 *    在 Android TV 上，方向键把焦点移到 TextInput 只是「有焦点」，不会进入
 *    编辑态、也不会唤起输入法；只有显式 focus() 才能真正开始输入。
 *  - `showSoftInputOnFocus` 必须保留，否则遥控器自带输入法也调不出来。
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
import { Search, X } from "lucide-react-native";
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
  /** 紧凑高度：电视 / 投影仪上避免搜索框过高把结果区挤到屏幕外 */
  dense?: boolean;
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
  dense = false,
}: SearchInputProps) {
  const fallbackRef = useRef<TextInput>(null);
  const ref = inputRef ?? fallbackRef;
  const [focused, setFocused] = useState(false);
  const metrics = useCompactLayout();
  const isTVLike = metrics.isTVLike;

  const setFocus = (next: boolean) => {
    setFocused(next);
    onFocusChange?.(next);
  };

  /**
   * 遥控器 OK / 鼠标点击落在输入框任意位置时，主动把焦点交给 TextInput。
   *
   * 这是电视端「搜索框能输入」的关键：仅靠方向键聚焦不会进入编辑态，
   * 必须显式 focus() 才会触发 onFocus 并配合 showSoftInputOnFocus 弹出键盘。
   */
  const activate = () => {
    ref.current?.focus();
  };

  const hintVisible = showRemoteHint ?? isTVLike;

  return (
    <View style={[styles.row, style]}>
      <Pressable
        onPress={activate}
        accessibilityLabel={`${placeholder}，按 OK 开始输入`}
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
      </Pressable>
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
});
