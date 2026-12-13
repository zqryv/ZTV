/**
 * 旧包（无构建指纹）的更新判定回归。
 *
 * 背景：用户装上不带 build-info.json 的旧包后，版本号与远端相同，
 * 旧实现用 `if (!localBuildId || !remote) return false` 直接短路，
 * 导致这批用户**永远收不到**「版本号不变但内容变了」的更新提示。
 * 这里把本机指纹 mock 成空串，专门守住这条路径。
 */
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));

jest.mock("react-native-toast-message", () => ({ show: jest.fn() }));
jest.mock("expo-file-system", () => ({ documentDirectory: null }));
jest.mock("expo-intent-launcher", () => ({}));

jest.mock("@/constants/BuildInfo", () => ({
  LOCAL_BUILD_INFO: { buildId: "", version: "2.8.1", builtAt: "" },
  getLocalBuildId: () => "",
}));

// eslint-disable-next-line import/first
import updateService from "@/services/updateService";

const current = updateService.getCurrentVersion();

describe("旧包（本机无指纹）也能识别内容更新", () => {
  it("版本号相同 + 远端有指纹 → 有更新（本次核心修复）", () => {
    expect(updateService.isUpdateAvailable(current, "56c5c8447c724578")).toBe(true);
  });

  it("版本号相同 + 远端无指纹 → 无更新，避免误报", () => {
    expect(updateService.isUpdateAvailable(current, "")).toBe(false);
    expect(updateService.isUpdateAvailable(current, "   ")).toBe(false);
  });

  it("远端版本更高 → 有更新", () => {
    const parts = current.split(".");
    const bumped = [...parts.slice(0, -1), String((parseInt(parts[parts.length - 1], 10) || 0) + 1)].join(".");
    expect(updateService.isUpdateAvailable(bumped, "56c5c8447c724578")).toBe(true);
  });

  it("远端版本更低 → 无更新，不提示降级", () => {
    const parts = current.split(".").map((p) => parseInt(p, 10) || 0);
    const lower = [...parts.slice(0, -1), String(Math.max(0, parts[parts.length - 1] - 1))].join(".");
    expect(updateService.isUpdateAvailable(lower, "56c5c8447c724578")).toBe(false);
  });
});
