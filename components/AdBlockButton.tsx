/**
 * 播放页去广告按钮（v2.7.0）。
 *
 * 为什么需要这个组件
 * ------------------
 * `PlayerControls` 只在 `deviceType === "tv"` 时渲染，手机 / 平板走的是
 * expo-av 的原生控件条，没有可插入按钮的位置。但去广告开关是「设置」性质，
 * 必须在所有端都能看见、都能切换，否则移动端用户无法开启。
 *
 * 因此这里做一个轻量的悬浮按钮：右上角常驻，不遮挡原生控件（原生控件条
 * 在点击时才会出现，且位于底部），开机即可见，状态用颜色 + 图标 + 文案
 * 三重编码，10-foot 与手持距离都能读清。
 *
 * 交互：单次点击即切换，切换结果立即持久化；若检测到并删除了广告，
 * 按钮下方会补一行「已跳过 N 段」，给出可验证的反馈。
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ShieldCheck, ShieldOff } from 'lucide-react-native';
import { useAdBlockStore } from "@/stores/adBlockStore";

interface AdBlockButtonProps {
  /** 是否显示（控制条隐藏时也显示，用 opacity 表达层级） */
  visible?: boolean;
}

export function AdBlockButton({ visible = true }: AdBlockButtonProps) {
  const enabled = useAdBlockStore((s) => s.enabled);
  const preparing = useAdBlockStore((s) => s.preparing);
  const stats = useAdBlockStore((s) => s.lastStats);
  const applied = useAdBlockStore((s) => s.lastApplied);
  const toggle = useAdBlockStore((s) => s.toggle);

  const removed = applied ? stats.removedSegments + stats.removedVariants : 0;

  return (
    <View
      style={[styles.wrapper, { opacity: visible ? 1 : 0.45 }]}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={toggle}
        accessibilityRole="switch"
        accessibilityState={{ checked: enabled }}
        accessibilityLabel={enabled ? '去广告已开启，点击关闭' : '去广告已关闭，点击开启'}
        style={({ pressed }) => [
          styles.button,
          enabled ? styles.on : styles.off,
          pressed && styles.pressed,
        ]}
      >
        {enabled ? (
          <ShieldCheck color="#00E6A8" size={18} />
        ) : (
          <ShieldOff color="#9AA4B2" size={18} />
        )}
        <Text style={[styles.label, enabled ? styles.labelOn : styles.labelOff]}>
          {preparing ? '过滤中…' : enabled ? '去广告 开' : '去广告 关'}
        </Text>
      </Pressable>

      {enabled && removed > 0 && (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>已跳过 {removed} 段</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 16,
    right: 16,
    alignItems: 'flex-end',
    zIndex: 30,
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 2,
  },
  on: {
    borderColor: '#00E6A8',
    backgroundColor: 'rgba(0, 230, 168, 0.2)',
  },
  off: {
    borderColor: 'rgba(154, 164, 178, 0.55)',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  pressed: {
    transform: [{ scale: 0.96 }],
    opacity: 0.85,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
  },
  labelOn: {
    color: '#00E6A8',
  },
  labelOff: {
    color: '#C8D0DA',
  },
  badge: {
    marginTop: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  badgeText: {
    color: '#C8D0DA',
    fontSize: 11,
  },
});
