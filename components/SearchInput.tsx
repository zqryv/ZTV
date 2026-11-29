/**
 * 统一可聚焦搜索输入框（v2.5.0 建立，v2.6.0 遥控器交互修复）。
 *
 * 历史焦点缺陷（已修复）：
 *  1) 旧 app/search.tsx 用 TouchableOpacity 包住 TextInput，父层 onPress 抢走了
 *     指针事件，且 onFocus 里还会 setShowKeyboard(false) 把屏幕键盘收掉；
 *  2) 旧 app/music.tsx 在 TV / 大屏上写死 focusable={!isTVLike}，等于禁止聚焦。
 *
 * v2.5.0：普通 View 作容器（不拦截指针）、TextInput 自身负责聚焦，所有平台一律
 * editable / focusable，TV 上只关闭「系统软键盘」而保留屏幕键盘，清空按钮移到
 * 输入框外层同级。
 *
 * v2.6.0：新增遥控器「激活输入框」链路——
 *  - onActivate：当遥控器 OK 键落到输入框（onFocus）时通知页面展开屏幕键盘，
 *    解决「退出键盘后无法再次调起」；
 *  - 聚焦时容器用 focusBorderWidth 翡翠绿描边 + 底色高亮，选中区域清晰可见；
 *  - 新增「按 OK 输入」焦点提示，明确告知遥控器用户如何唤起键盘。
 */
import React, { useRef, useState } from "react";
import {
  View,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
} from "react-native";
import { Search, X } from "lucide-react-native";
import { ThemedText } from "@/components/ThemedText";
import { Colors } from "@/constants/Colors";
import { useCompactLayout } from "@/utils/DesignTokens";

export interface SearchInputProps {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit?: () => void;
  onClear?: () => void;
  onFocusChange?: (focused: boolean) => void;
  /** 输入框被聚焦时触发：遥控器 OK 落到此处即展开屏幕键盘 */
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

  const hintVisible = showRemoteHint ?? isTVLike;

  return (
    <View style={[styles.row, style]}>
      {/* 普通 View，不再用 TouchableOpacity 拦截点击 */}
      <View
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
          /** TV / 投影只关系统软键盘，屏幕键盘保持可用 */
          showSoftInputOnFocus={!isTVLike}
          autoFocus={autoFocus}
          accessibilityLabel={placeholder}
        />
        {!!composing && (
          <View style={styles.composing}>
            <ThemedText style={{ fontSize: metrics.caption, color: Colors.brand.accent }}>
              {composing}
            </ThemedText>
          </View>
        )}
        {hintVisible && !focused && (
          <ThemedText style={[styles.okHint, { fontSize: metrics.caption }]}>按 OK 输入</ThemedText>
        )}
      </View>
      {(value.length > 0 || !!composing) && onClear && (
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
          <X size={isTVLike ? 20 : 16} color={Colors.text.tertiary} />
        </TouchableOpacity>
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
  composing: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: "rgba(0,230,168,0.12)",
    borderRadius: 4,
  },
  okHint: { color: Colors.brand.accent, marginLeft: "auto", opacity: 0.85 },
  clearButton: { alignItems: "center", justifyContent: "center" },
});
