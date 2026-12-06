/**
 * 统一可聚焦搜索输入框。
 *
 * 关键约束（v2.7.1 回归修复）：
 *  - 外层只用普通 View，不用 TouchableOpacity 包裹，避免父层抢走指针事件；
 *  - 但**必须**提供「按一下就把焦点交给输入框」的能力：TV / 投影仪的遥控器
 *    方向键把焦点移到输入框后，原生 TextInput 并不会自动进入编辑态，
 *    表现就是「能看到框，但打不出字、也调不出系统输入法」；
 *  - onActivate 用于页面在输入框被激活时做联动（例如展开屏幕键盘）。
 *
 * 两条输入路径同时保留，互为兜底：
 *  1) 原生输入法：聚焦即 showSoftInputOnFocus，手机 / 支持输入法的 TV 直接敲；
 *  2) 自绘屏幕键盘：onActivate 通知页面展开，纯遥控器设备也能输入。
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
  /** 输入框被激活（聚焦 / 按下）时触发：页面据此展开屏幕键盘 */
  onActivate?: () => void;
  placeholder?: string;
  inputRef?: React.RefObject<TextInput>;
  /** 组合中的拼音串，显示在输入框右侧提示区 */
  composing?: string;
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
  autoFocus?: boolean;
  /** 是否显示遥控器 OK 提示（默认跟随大屏） */
  showRemoteHint?: boolean;
}

export function SearchInput({
  value,
  onChangeText,
  onSubmit,
  onClear,
  onFocusChange,
  onActivate,
  placeholder = "输入关键词",
  inputRef,
  composing,
  style,
  inputStyle,
  autoFocus = false,
  showRemoteHint,
}: SearchInputProps) {
  const fallbackRef = useRef<TextInput>(null);
  const ref = inputRef ?? fallbackRef;
  const [focused, setFocused] = useState(false);
  const metrics = useCompactLayout();
  const isTVLike = metrics.isTVLike;

  const setFocus = (next: boolean) => {
    setFocused(next);
    onFocusChange?.(next);
    if (next) onActivate?.();
  };

  /**
   * 遥控器 OK / 鼠标点击落在输入框任意位置时，主动把焦点交给 TextInput。
   *
   * 这是「搜索框无法输入」的直接修复：TV 上 TextInput 被方向键选中只是
   * 「有焦点」，不进入编辑态，也永远不弹输入法；必须显式 focus() 才会
   * 打开系统键盘 / 触发 onFocus 从而展开屏幕键盘。
   */
  const activate = () => {
    ref.current?.focus();
    onActivate?.();
  };

  const hintVisible = showRemoteHint ?? isTVLike;

  return (
    <View style={[styles.row, style]}>
      {/* 普通 View 作容器，但挂 Pressable 承接点击 / 遥控器 OK */}
      <Pressable
        onPress={activate}
        style={[
          styles.inputContainer,
          {
            minHeight: metrics.minTouchTarget,
            borderColor: focused ? Colors.brand.accent : Colors.surface.border,
            borderWidth: focused ? metrics.focusBorderWidth : 2,
            backgroundColor: focused ? "rgba(0,230,168,0.10)" : Colors.surface.overlay,
            borderRadius: metrics.radiusSm,
            paddingHorizontal: Math.round(metrics.gapSm + 4),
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
          editable={true}
          focusable={true}
          showSoftInputOnFocus={true}
          autoFocus={autoFocus}
          accessibilityLabel={placeholder}
        />
        {/* 组合中的拼音：明确告知用户「还没上屏」，避免以为输入丢了 */}
        {!!composing && (
          <View style={styles.composingBox}>
            <HintText text={composing} fontSize={metrics.caption} />
          </View>
        )}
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
          <HintText text="按 OK 输入" fontSize={metrics.caption} muted />
        </View>
      )}
    </View>
  );
}

/** 小号提示文本，用于拼音组合串与遥控器提示 */
function HintText({
  text,
  fontSize,
  muted,
}: {
  text: string;
  fontSize: number;
  muted?: boolean;
}) {
  return (
    <Text
      style={{
        fontSize,
        color: muted ? Colors.text.tertiary : Colors.brand.accent,
      }}
      numberOfLines={1}
    >
      {text}
    </Text>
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
  composingBox: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(0,230,168,0.16)",
  },
  remoteHint: { paddingHorizontal: 4 },
  clearButton: { alignItems: "center", justifyContent: "center" },
});
