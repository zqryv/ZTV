/**
 * 遥控器可激活的文本输入框（早期版本 修复「只能输入名称、地址框选不中」）。
 *
 * 为什么需要它
 * ------------
 * 在 Android TV / 投影仪上，`TextInput` 被方向键选中只是「获得焦点」，
 * **不会进入编辑态、也不会弹出输入法**。用户看到的是「框在那儿，但打不出字」。
 * 唯一可靠的做法是显式调用 `focus()`。而 `autoFocus` 只在挂载时生效一次，
 * 所以弹窗里只有第一个（带 autoFocus 的）输入框能用 —— 这正是
 * 「添加电台只能输名称，地址框选不中」的真实原因。
 *
 * 本组件把「整行可点 / 可按 OK → focus()」封装起来：
 *   - 外层 Pressable 承接遥控器 OK 与鼠标点击；
 *   - TextInput 自身仍是真正的输入控件（原生输入法照常工作）；
 *   - 可选前缀（如 https://）作为装饰渲染，不占据输入框的命中区域；
 *   - 聚焦时统一翡翠绿描边，10-foot 距离能看清当前在编辑哪一格。
 */
import React, { useRef, useState } from "react";
import {
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
  TextInputProps,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { useCompactLayout } from "@/utils/DesignTokens";

export interface FocusableTextInputProps
  extends Omit<TextInputProps, "style" | "value" | "onChangeText"> {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  /** 输入框左侧的装饰前缀，例如 https:// ；不可聚焦、不参与命中 */
  prefix?: string;
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
  /** 外部持有的 ref，便于 onSubmitEditing 跳到下一个输入框 */
  inputRef?: React.RefObject<TextInput>;
  /** 是否自动聚焦（弹窗里只应有一个） */
  autoFocus?: boolean;
}

export function FocusableTextInput({
  value,
  onChangeText,
  placeholder,
  prefix,
  style,
  inputStyle,
  inputRef,
  autoFocus,
  onFocus,
  onBlur,
  ...rest
}: FocusableTextInputProps) {
  const fallbackRef = useRef<TextInput>(null);
  const ref = inputRef ?? fallbackRef;
  const [focused, setFocused] = useState(false);
  const metrics = useCompactLayout();

  return (
    <Pressable
      // 遥控器 OK / 点击整行都进入编辑态，而不是只把「焦点」挪过来
      onPress={() => ref.current?.focus()}
      style={[
        styles.row,
        {
          minHeight: Math.max(44, metrics.minTouchTarget * 0.8),
          borderRadius: metrics.radiusSm - 2,
          borderWidth: focused ? Math.max(2, metrics.focusBorderWidth) : 1,
          borderColor: focused ? Colors.brand.accent : Colors.surface.border,
          backgroundColor: focused ? "rgba(0,230,168,0.10)" : Colors.surface.overlay,
        },
        style,
      ]}
    >
      {!!prefix && (
        <Text
          style={[styles.prefix, { fontSize: metrics.body }]}
          // 前缀只是视觉提示，不应该被读屏当成独立控件
          accessible={false}
          numberOfLines={1}
        >
          {prefix}
        </Text>
      )}
      <TextInput
        ref={ref}
        style={[
          styles.input,
          { fontSize: metrics.body, color: Colors.text.primary },
          inputStyle,
        ]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#888"
        // 合并外部 onFocus/onBlur 与内部焦点态：早期把 {...rest} 放在后面会覆盖
        // setFocused，导致调用方传入 onFocus 时高亮态失效。
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        editable
        focusable
        showSoftInputOnFocus
        autoFocus={autoFocus}
        accessibilityLabel={placeholder}
        {...rest}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  prefix: {
    color: Colors.brand.accent,
    fontWeight: "600",
    marginRight: 2,
  },
  input: {
    flex: 1,
    minWidth: 0,
    // 让输入框撑满行高，命中区域尽可能大
    height: "100%",
    paddingVertical: 0,
  },
});
