/**
 * 统一遥控器焦点高亮按钮（v2.6.0 交互修复）。
 *
 * 背景：搜索 / 在线音乐 / 收音机 / 设置四界面此前大量使用裸 TouchableOpacity，
 * 遥控器（原生 TV 焦点引擎 与 Web 方向键桥接）聚焦时没有可见反馈，用户无法
 * 判断「当前选中了谁」，表现为「响应迟缓 / 无法选中」。本组件把焦点态收进
 * 组件内部，所有可交互元素复用同一套高亮规则：
 *   - onFocus / onBlur 驱动 focused 状态，方向与 OK 键单轨，不与业务 index 冲突；
 *   - 焦点时叠加翡翠绿描边 + 半透明底色 + 发光，10-foot 距离清晰可辨；
 *   - children 支持函数形式，可随焦点态切换文字颜色；
 *   - 透传 hasTVPreferredFocus / hitSlop / accessibilityLabel 等全部属性。
 */
import React, { useState } from "react";
import {
  TouchableOpacity,
  TouchableOpacityProps,
  StyleSheet,
  StyleProp,
  ViewStyle,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { useCompactLayout } from "@/utils/DesignTokens";

export interface FocusablePressableProps extends Omit<TouchableOpacityProps, "children"> {
  /** 聚焦时叠加的样式；不传则用默认翡翠绿焦点环 */
  focusStyle?: StyleProp<ViewStyle>;
  /** 是否启用默认焦点环，默认 true */
  focusRing?: boolean;
  /** 焦点变化回调（供页面同步状态，例如输入端联动展开键盘） */
  onFocusedChange?: (focused: boolean) => void;
  /** 可为函数，按焦点态渲染内容 */
  children?: React.ReactNode | ((state: { focused: boolean }) => React.ReactNode);
}

export function FocusablePressable({
  focusStyle,
  focusRing = true,
  onFocusedChange,
  onFocus,
  onBlur,
  style,
  activeOpacity,
  children,
  ...rest
}: FocusablePressableProps) {
  const [focused, setFocused] = useState(false);
  const metrics = useCompactLayout();
  const ring: ViewStyle = {
    borderColor: Colors.brand.accent,
    borderWidth: metrics.focusBorderWidth,
    backgroundColor: "rgba(0,230,168,0.14)",
    shadowColor: Colors.brand.accent,
    shadowOpacity: 0.7,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 0 },
    elevation: 6,
  };

  return (
    <TouchableOpacity
      {...rest}
      activeOpacity={activeOpacity ?? 0.7}
      onFocus={(event) => {
        setFocused(true);
        onFocusedChange?.(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onFocusedChange?.(false);
        onBlur?.(event);
      }}
      style={[style, focused && (focusStyle ?? (focusRing ? ring : null))]}
    >
      {typeof children === "function" ? children({ focused }) : children}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({});
