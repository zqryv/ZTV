import { getLayoutConfig, DeviceForm, DeviceType } from "../useResponsiveLayout";

/**
 * 首页/电视网格响应式标尺测试：验证按可用宽度均分列数与卡片宽高，
 * 保证「卡片宽 × 列数 + 间距 × (列数 - 1)」不超出屏幕可用宽度，不再出现裁切。
 */
jest.mock("@/utils/DeviceUtils", () => ({
  DeviceUtils: {
    getDeviceForm: jest.fn(() => "tv"),
    getFoldState: jest.fn(() => "unfolded"),
    isHarmonyOS: jest.fn(() => false),
    isHarmonyOSNext: jest.fn(() => false),
  },
}));

jest.mock("@/constants/DeviceProfiles", () => ({
  detectLegacyTvProfile: jest.fn(() => null),
}));

const rowWidth = (cfg: ReturnType<typeof getLayoutConfig>) =>
  cfg.cardWidth * cfg.columns + cfg.spacing * (cfg.columns - 1);

describe("getLayoutConfig 电视 / 机顶盒网格", () => {
  it("1080p 电视：列数 4~8，行宽恰好铺满可用宽度，卡片为竖版海报比例", () => {
    const cfg = getLayoutConfig("tv" as DeviceType, 1920, 1080, false, "tv" as DeviceForm);
    expect(cfg.columns).toBeGreaterThanOrEqual(4);
    expect(cfg.columns).toBeLessThanOrEqual(8);
    expect(cfg.cardWidth).toBe(
      Math.floor((1920 - cfg.spacing * 2 - cfg.spacing * (cfg.columns - 1)) / cfg.columns),
    );
    // 取整最多损失不到 1px/列，行宽贴近但不超出可用宽度
    expect(rowWidth(cfg)).toBeLessThanOrEqual(1920 - cfg.spacing * 2);
    expect(rowWidth(cfg)).toBeGreaterThan(1920 - cfg.spacing * 2 - cfg.columns);
    expect(cfg.cardHeight).toBeGreaterThan(cfg.cardWidth);
    // 4K 与 1080p 保持等比放大而非写死同尺寸
    const uhd = getLayoutConfig("tv" as DeviceType, 3840, 2160, false, "tv" as DeviceForm);
    expect(uhd.cardWidth).toBeGreaterThan(cfg.cardWidth);
    expect(rowWidth(uhd)).toBeLessThanOrEqual(3840 - uhd.spacing * 2);
  });

  it("机顶盒 / 低分辨率电视：行宽不超出可用宽度且不留右侧空白", () => {
    for (const width of [1280, 1366, 1600]) {
      const cfg = getLayoutConfig("tv" as DeviceType, width, Math.round(width * 0.5625), false, "setTopBox" as DeviceForm);
      expect(cfg.columns).toBeGreaterThanOrEqual(3);
      expect(cfg.columns).toBeLessThanOrEqual(7);
      expect(rowWidth(cfg)).toBeLessThanOrEqual(width - cfg.spacing * 2);
      expect(rowWidth(cfg)).toBeGreaterThan(width - cfg.spacing * 2 - cfg.columns);
    }
  });
});
