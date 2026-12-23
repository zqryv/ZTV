/**
 * 在线音乐页的大屏标尺（v2.8.1 MUSIC-UI-R3）。
 *
 * 旧实现直接沿用全局 `useCompactLayout()` 的 TV 字号与间距：
 *  - 4K / 投影仪上 resolutionScale 最高 1.6，字号与间距被同步放大到 1.6~1.8 倍；
 *  - 网格固定按 240 宽推列数，1080p 下 6 列每张卡片宽 300+，一屏只放得下一行半；
 *  - 不同分辨率下卡片宽度、标题字号、控件高度比例不一致，观感「整体过大」。
 *
 * 这里以 1920×1080 为设计基准重新推导一套**有上限**的音乐页标尺：
 *  - 缩放因子取「宽、高相对 1080p 的较小比例」，夹在 0.8~1.12，4K 不再线性放大；
 *  - 内容区最大宽度限制为 1920×scale，超宽屏居中显示，卡片不会被拉成巨幅；
 *  - 卡片目标宽度随缩放因子变化（约 186~260），列数按目标宽度反推并限制 2~8 列；
 *  - 字号 / 间距 / 控件高度逐项设上限，保持「标题 : 正文 : 辅助文字」比例稳定。
 *
 * 纯函数，不依赖 react-native，可直接被 Jest 与 Node 校验脚本加载。
 */
import type { CompactMetrics } from "@/utils/DesignTokens";

export interface MusicMetrics extends CompactMetrics {
  /** 相对 1080p 的收敛缩放因子（0.8~1.12） */
  scale: number;
  /** 内容区最大宽度（超宽屏居中） */
  frameWidth: number;
  /** 是否命中大屏收敛标尺 */
  isCompactLarge: boolean;
  /** 网格单张卡片的目标宽度 */
  cardTargetWidth: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.round(value)));

/** 由全局标尺推导音乐页专用标尺（大屏收敛、非大屏保持原值） */
export const getMusicMetrics = (base: CompactMetrics): MusicMetrics => {
  const large = base.isTVLike || base.isLargeScreen;
  if (!large) {
    return {
      ...base,
      scale: 1,
      frameWidth: base.contentWidth,
      isCompactLarge: false,
      cardTargetWidth: 220,
    };
  }

  const width = Math.max(1, base.width);
  const height = Math.max(1, base.height);
  const scale = Math.min(1.12, Math.max(0.8, Math.min(width / 1920, height / 1080)));
  const frameWidth = Math.min(base.contentWidth, Math.round(1920 * scale));

  return {
    ...base,
    isTVLike: true,
    isCompactLarge: true,
    scale,
    frameWidth,
    contentWidth: frameWidth,
    cardTargetWidth: clamp((base.isTVLike ? 232 : 220) * scale, 180, 260),
    gap: clamp(10 * scale, 8, 12),
    gapSm: clamp(6 * scale, 5, 8),
    radius: clamp(14 * scale, 12, 16),
    radiusSm: clamp(9 * scale, 8, 11),
    headerHeight: clamp(38 * scale, 34, 44),
    pageTitle: clamp(22 * scale, 20, 26),
    sectionTitle: clamp(17 * scale, 15, 20),
    body: clamp(14 * scale, 13, 16),
    caption: clamp(11.5 * scale, 11, 13),
    cardPadding: clamp(12 * scale, 10, 14),
    coverSize: clamp(170 * scale, 150, 200),
    playButton: clamp(46 * scale, 40, 54),
    roundControl: clamp(36 * scale, 32, 42),
    keyHeight: clamp(40 * scale, 34, 46),
    minTouchTarget: clamp(52 * scale, 48, 60),
    // 电视 10-foot 距离下 4px 亮边 + 发光 + 放大，比 3px 更容易一眼定位
    focusBorderWidth: 4,
  };
};

/**
 * 网格列数与卡片宽度。
 *  - 大屏：按目标卡片宽度反推列数（2~8 列），1080p 约 7 列 / 261px，4K 仍约 261px；
 *  - 非大屏保持旧行为：宽屏 2~4 列，手机单列。
 */
export const getMusicGrid = (
  metrics: MusicMetrics,
  isWide: boolean,
): { columns: number; cardWidth: number } => {
  const gap = metrics.gapSm;
  let columns: number;
  if (metrics.isCompactLarge) {
    const target = metrics.cardTargetWidth || 232;
    columns = isWide
      ? Math.min(8, Math.max(2, Math.floor((metrics.contentWidth + gap) / (target + gap))))
      : 1;
  } else {
    columns = isWide
      ? Math.max(
          2,
          Math.min(
            Math.floor((metrics.contentWidth + gap) / (240 + gap)),
            metrics.isTVLike ? 6 : 4,
          ),
        )
      : 1;
  }
  const cardWidth = Math.max(
    150,
    Math.floor((metrics.contentWidth - gap * Math.max(0, columns - 1)) / columns),
  );
  return { columns, cardWidth };
};
