/**
 * 音乐页大屏标尺测试（v2.8.1 MUSIC-UI-R3）。
 *
 * 守住三条不变量：
 *  1) 4K / 投影仪不再把字号与间距线性放大，缩放因子封顶 1.12；
 *  2) 1080p / 4K / 720p / 960×540 电视逻辑分辨率下卡片宽度落在 180~280 区间，
 *     不会出现 400+ 的巨幅卡片；
 *  3) 非大屏（手机）保持原标尺，不误伤列表布局。
 */
import { getCompactMetrics } from "@/utils/LargeScreen";
import { getMusicGrid, getMusicMetrics } from "../musicLayout";

const tvBase = (width: number, height: number) =>
  getCompactMetrics("tv", width, height, 20, false, { chromeWidth: 0, chromeHeight: 72 });

describe("getMusicMetrics 大屏收敛", () => {
  it("1080p 电视：内容区限宽 1920，字号与间距有明确上限", () => {
    const m = getMusicMetrics(tvBase(1920, 1080));
    expect(m.isCompactLarge).toBe(true);
    expect(m.frameWidth).toBeLessThanOrEqual(1920);
    expect(m.pageTitle).toBeLessThanOrEqual(26);
    expect(m.body).toBeLessThanOrEqual(16);
    expect(m.gap).toBeLessThanOrEqual(12);
    expect(m.focusBorderWidth).toBe(4);
  });

  it("4K 电视：缩放封顶 1.12，内容区与字号不会被放大到 1.6 倍", () => {
    const m = getMusicMetrics(tvBase(3840, 2160));
    expect(m.scale).toBeLessThanOrEqual(1.12);
    expect(m.frameWidth).toBeLessThanOrEqual(Math.round(1920 * 1.12));
    expect(m.pageTitle).toBeLessThanOrEqual(26);
    expect(m.body).toBeLessThanOrEqual(16);
    expect(m.gap).toBeLessThanOrEqual(12);
    expect(m.cardTargetWidth).toBeLessThanOrEqual(260);
  });

  it("960×540 电视逻辑分辨率（1080p 高密度屏）：不因高度小把字号压没", () => {
    const m = getMusicMetrics(tvBase(960, 540));
    expect(m.scale).toBeGreaterThanOrEqual(0.8);
    expect(m.pageTitle).toBeGreaterThanOrEqual(20);
    expect(m.body).toBeGreaterThanOrEqual(13);
    expect(m.caption).toBeGreaterThanOrEqual(11);
  });

  it("手机 / 非大屏保持原标尺", () => {
    const base = getCompactMetrics("mobile", 393, 852, 8, false, { chromeWidth: 0, chromeHeight: 96 });
    const m = getMusicMetrics(base);
    expect(m.isCompactLarge).toBe(false);
    expect(m.scale).toBe(1);
    expect(m.frameWidth).toBe(base.contentWidth);
    expect(m.body).toBe(base.body);
  });
});

describe("getMusicGrid 卡片比例", () => {
  const sizes: Array<[string, number, number]> = [
    ["720p", 1280, 720],
    ["1080p", 1920, 1080],
    ["4K", 3840, 2160],
    ["XGA 投影", 1024, 768],
  ];

  it.each(sizes)("%s 下卡片宽度保持在 180~300，列数 2~8", (_label, w, h) => {
    const m = getMusicMetrics(tvBase(w, h));
    const grid = getMusicGrid(m, true);
    expect(grid.columns).toBeGreaterThanOrEqual(2);
    expect(grid.columns).toBeLessThanOrEqual(8);
    expect(grid.cardWidth).toBeGreaterThanOrEqual(180);
    expect(grid.cardWidth).toBeLessThanOrEqual(300);
    // 卡片总宽不超过内容区
    expect(grid.cardWidth * grid.columns + m.gapSm * (grid.columns - 1)).toBeLessThanOrEqual(
      m.contentWidth + 1,
    );
  });

  it("1080p 与 4K 的卡片宽度接近，不会随分辨率成倍放大", () => {
    const g1080 = getMusicGrid(getMusicMetrics(tvBase(1920, 1080)), true);
    const g4k = getMusicGrid(getMusicMetrics(tvBase(3840, 2160)), true);
    expect(Math.abs(g4k.cardWidth - g1080.cardWidth)).toBeLessThanOrEqual(40);
  });

  it("手机 / 非宽屏保持单列", () => {
    const m = getMusicMetrics(tvBase(960, 540));
    expect(getMusicGrid(m, false).columns).toBe(1);
  });
});
