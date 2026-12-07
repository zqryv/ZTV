import { Platform, Dimensions } from "react-native";
import {
  detectLegacyTvProfile,
  isUnsupportedAndroidRuntime,
  getAndroidApiLevel,
  DeviceProfile,
} from "@/constants/DeviceProfiles";

jest.mock("react-native", () => ({
  Dimensions: { get: jest.fn() },
  Platform: { OS: "android", isTV: true, constants: {} },
}));

const RN = require("react-native") as any;
const mockedDimensions = Dimensions as jest.Mocked<typeof Dimensions>;

const setConstants = (constants: any) => {
  RN.Platform.constants = constants;
};
const setOS = (os: string) => {
  RN.Platform.OS = os;
};

beforeEach(() => {
  setOS("android");
  RN.Platform.isTV = true;
  setConstants({});
  mockedDimensions.get.mockReturnValue({ width: 1920, height: 1080, scale: 1, fontScale: 1 });
});

describe("联想 ideatv40E31Y 设备档案", () => {
  it("能通过 ro.product.model 识别 ideatv40E31Y", () => {
    setConstants({ Model: "ideatv40E31Y", Brand: "Lenovo" });
    const profile = detectLegacyTvProfile();
    expect(profile).not.toBeNull();
    expect(profile?.model).toBe("ideatv40E31Y");
    expect(profile?.displayName).toContain("40E31Y");
  });

  it("能通过平台代号 E31Y / 硬件版本 H-E31Y-1 识别", () => {
    setConstants({ device: "E31Y" });
    expect(detectLegacyTvProfile()).not.toBeNull();

    setConstants({ Device: "H-E31Y-1" });
    expect(detectLegacyTvProfile()).not.toBeNull();
  });

  it("大小写与空格差异不影响识别", () => {
    setConstants({ Model: "  IdeaTV 40E31Y " });
    expect(detectLegacyTvProfile()).not.toBeNull();
  });

  it("其他机型不会被误判（不能把所有人当老电视）", () => {
    setConstants({ Model: "MI TV 4A", Brand: "Xiaomi" });
    expect(detectLegacyTvProfile()).toBeNull();

    setConstants({ Model: "NVIDIA SHIELD Android TV" });
    expect(detectLegacyTvProfile()).toBeNull();

    // 形近型号：40E31 不等于 40E31Y
    setConstants({ Model: "ideatv40E31" });
    expect(detectLegacyTvProfile()).toBeNull();
  });

  it("命中后应标记为不支持当前运行时（API 15 < 21）", () => {
    setConstants({ Model: "ideatv40E31Y", Version: "15" });
    const profile = detectLegacyTvProfile();
    expect(profile?.unsupportedRuntime).toBe(true);
    expect(profile?.compactLayout).toBe(true);
  });
});

describe("Android API 版本与运行时判定", () => {
  it("从 Platform.constants.Version 读取 API 等级", () => {
    setConstants({ Version: 15 });
    expect(getAndroidApiLevel()).toBe(15);
  });

  it("从 Build.VERSION.SDK_INT 读取 API 等级", () => {
    setConstants({ Build: { VERSION: { SDK_INT: 30 } } });
    expect(getAndroidApiLevel()).toBe(30);
  });

  it("Android 4.0.4（API 15）被判定为不支持运行时", () => {
    setConstants({ Version: 15 });
    expect(isUnsupportedAndroidRuntime()).toBe(true);
  });

  it("API 21 及以上判定为支持", () => {
    setConstants({ Version: 21 });
    expect(isUnsupportedAndroidRuntime()).toBe(false);
    setConstants({ Version: 34 });
    expect(isUnsupportedAndroidRuntime()).toBe(false);
  });

  it("Web 端永不受 API 限制（react-native-web 没有 Android 版本号）", () => {
    setOS("web");
    setConstants({ Version: 15 });
    expect(isUnsupportedAndroidRuntime()).toBe(false);
  });

  it("取不到版本号时不误判为不支持", () => {
    setConstants({});
    expect(getAndroidApiLevel()).toBe(0);
    expect(isUnsupportedAndroidRuntime()).toBe(false);
  });
});

describe("DeviceProfile 查询入口", () => {
  it("未命中机型时返回安全的默认值", () => {
    setConstants({ Model: "Some Other TV" });
    expect(DeviceProfile.get()).toBeNull();
    expect(DeviceProfile.useCompactLayout()).toBe(false);
    expect(DeviceProfile.getInteractionDebounce()).toBe(300);
    expect(DeviceProfile.getMaxConcurrentImages()).toBe(8);
    expect(DeviceProfile.shouldReduceMotion()).toBe(false);
    expect(DeviceProfile.describe()).toBe("");
  });

  it("命中机型时给出收紧后的预算", () => {
    setConstants({ Model: "ideatv40E31Y" });
    expect(DeviceProfile.useCompactLayout()).toBe(true);
    // A9 双核 + 1GB：防抖必须比通用值更长，否则连点会重复触发
    expect(DeviceProfile.getInteractionDebounce()).toBeGreaterThan(300);
    // 1GB DDR3 下并发图片要压低，避免 OOM
    expect(DeviceProfile.getMaxConcurrentImages()).toBeLessThan(8);
    expect(DeviceProfile.shouldReduceMotion()).toBe(true);
    expect(DeviceProfile.describe()).toContain("1920×1080");
  });
});
