/**
 * 本地安装包复用判定回归。
 *
 * 同版本覆盖发布后，旧 APK 与新 APK 体积常只差几百 KB。
 * 若只看「体积 >= 下限」，旧包会被当成新包复用，用户点了更新装的还是旧界面。
 * 这里验证体积必须精确匹配期望值才允许复用。
 */
const mockInfo = jest.fn(async (_path?: string) => ({ exists: false, size: 0 } as any));

jest.mock("expo-file-system", () => ({
  documentDirectory: "file:///doc/",
  getInfoAsync: (path?: string) => mockInfo(path),
  deleteAsync: jest.fn(async () => undefined),
}));

jest.mock("@/utils/Logger", () => ({
  __esModule: true,
  default: { withTag: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) },
}));

// eslint-disable-next-line import/first
import { findExistingAsset } from "@/services/updateDownloader";

const TARGET = "file:///doc/ZTV-v2.8.1-android-tv-56c5c8447c72.apk";

describe("findExistingAsset（跨构建不复用旧包）", () => {
  beforeEach(() => {
    mockInfo.mockReset();
  });

  it("文件不存在 → 不可复用", async () => {
    mockInfo.mockResolvedValue({ exists: false, size: 0 });
    expect(await findExistingAsset(TARGET, 1024, 100000)).toBe(0);
  });

  it("体积与期望值一致 → 可复用", async () => {
    mockInfo.mockResolvedValue({ exists: true, size: 100000 });
    expect(await findExistingAsset(TARGET, 1024, 100000)).toBe(100000);
  });

  it("体积差在容差内（文件系统块对齐）→ 可复用", async () => {
    mockInfo.mockResolvedValue({ exists: true, size: 100000 + 512 });
    expect(await findExistingAsset(TARGET, 1024, 100000)).toBe(100512);
  });

  it("旧包体积达标但与新包不一致 → 不可复用（本次核心修复）", async () => {
    // 同版本覆盖后旧包体积往往只差几百 KB，仍会被旧逻辑当成「已下载完」
    mockInfo.mockResolvedValue({ exists: true, size: 994000 });
    expect(await findExistingAsset(TARGET, 1024, 1000000)).toBe(0);
  });

  it("期望体积未知（0）时退回下限判断，保持旧行为", async () => {
    mockInfo.mockResolvedValue({ exists: true, size: 994000 });
    expect(await findExistingAsset(TARGET, 1024, 0)).toBe(994000);
  });

  it("体积低于下限 → 不可复用", async () => {
    mockInfo.mockResolvedValue({ exists: true, size: 100 });
    expect(await findExistingAsset(TARGET, 1024, 100000)).toBe(0);
  });

  it("读取文件信息抛错 → 静默返回 0，不阻断下载", async () => {
    mockInfo.mockRejectedValue(new Error("ENOENT"));
    expect(await findExistingAsset(TARGET, 1024, 100000)).toBe(0);
  });
});
