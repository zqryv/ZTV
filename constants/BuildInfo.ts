/**
 * 本地构建信息（随包编译进 App）。
 *
 * build-info.json 由 scripts/writeBuildInfo.js 依据源码 / 数据内容生成，
 * 只要原代码或数据有任何改动，buildId 就会变化——因此版本号保持不变时，
 * 客户端依然能识别出「远端已换了新构建」。
 *
 * 读取失败时优雅退化为空值：此时更新判定退回到「只比版本号」的旧行为，
 * 不会因为清单缺失而导致更新功能整体不可用。
 */
import raw from "../build-info.json";

export interface LocalBuildInfo {
  buildId: string;
  version: string;
  builtAt: string;
}

const fallback: LocalBuildInfo = {
  buildId: "",
  version: "",
  builtAt: "",
};

let value: LocalBuildInfo = fallback;
try {
  const parsed = raw as Partial<LocalBuildInfo>;
  value = {
    buildId: typeof parsed.buildId === "string" ? parsed.buildId : "",
    version: typeof parsed.version === "string" ? parsed.version : "",
    builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : "",
  };
} catch {
  value = fallback;
}

export const LOCAL_BUILD_INFO: LocalBuildInfo = value;

/** 当前安装包的构建指纹；为空表示该包未携带构建信息（旧版本） */
export const getLocalBuildId = (): string => LOCAL_BUILD_INFO.buildId;
