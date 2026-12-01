/**
 * 统一可聚焦搜索输入框。
 *
 * 关键约束：TextInput 自身负责聚焦，外层只用普通 View，不用 TouchableOpacity
 * 包裹，也不在 onFocus 时触发任何「展开 / 收起自绘键盘」逻辑。
 * 所有平台一律 editable / focusable，并允许系统或 TV 系统键盘弹出；
 * 清空按钮与输入框同级，避免抢走指针 / 遥控器焦点。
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
}: SearchInputProps) {
  const fallbackRef = useRef<TextInput>(null);
  const ref = inputRef ?? fallbackRef;
  const [focused, setFocused] = useState(false);
  const metrics = useCompactLayout();

  const handleFocus = () => {
    setFocused(true);
    onFocusChange?.(true);
  };

  const handleBlur = () => {
    setFocused(false);
    onFocusChange?.(false);
  };

  return (
    <View style={[styles.row, style]}>
      {/* 普通 View，不拦截点击与遥控器 OK 键 */}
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
          onFocus={handleFocus}
          onBlur={handleBlur}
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
  clearButton: { alignItems: "center", justifyContent: "center" },
});
