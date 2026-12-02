#!/usr/bin/env node
/**
 * 生成构建指纹 build-info.json。
 *
 * 目的：版本号保持不变时，只要「原代码或数据」有任何改动，也能被客户端识别为新版本。
 *
 * 做法：对参与运行的全部源码 / 数据 / 资源文件按「相对路径 + 内容」排序后做
 * FNV-1a 64 位滚动哈希，得到确定性的 buildId（同一份源码永远得到同一个值，
 * 与构建时间无关）。客户端把 buildId 编译进包里，运行时与远端 build-info.json
 * 比对，不一致即视为「有新版本可用」。
 *
 * 用法：
 *   node scripts/writeBuildInfo.js            # 生成 / 覆盖 build-info.json
 *   node scripts/writeBuildInfo.js --check    # 只校验，过期则退出码 1（供 CI 使用）
 *   node scripts/writeBuildInfo.js --print    # 只打印 buildId，不写文件
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const OUTPUT = "build-info.json";
const OUTPUT_ABS = path.join(ROOT, OUTPUT);

/** 参与指纹计算的目录（顺序无关，内部会排序） */
const SOURCE_DIRS = [
  "app",
  "components",
  "constants",
  "hooks",
  "modules",
  "services",
  "stores",
  "utils",
  "public",
  "module-packs",
  "assets",
];

/** 参与指纹计算的单文件 */
const SOURCE_FILES = [
  "package.json",
  "app.json",
  "module-registry.json",
  "tsconfig.json",
  "babel.config.js",
  "metro.config.js",
];

/** 永远不应参与指纹的路径片段（构建产物 / 依赖 / 临时文件） */
const IGNORE_SEGMENTS = [
  "node_modules",
  ".git",
  ".expo",
  "web-build",
  "dist",
  "coverage",
  ".yarncache",
];

/** 与运行无关、频繁变动但不应触发更新的文件后缀 */
const IGNORE_EXT = [".log", ".map", ".tsbuildinfo"];

/**
 * 需要做换行归一化的文本后缀。
 *
 * 关键：Windows 本地检出是 CRLF、CI（Linux）是 LF，若直接按原始字节哈希，
 * 同一份源码在两个平台会算出不同 buildId，导致「本地提交的指纹」与
 * 「CI 打包进安装包的指纹」不一致。统一去 CR 后即可跨平台稳定。
 * （模块包校验也曾踩过同样的坑，见 modules/checksum.ts。）
 */
const TEXT_EXT = [
  ".ts", ".tsx", ".js", ".jsx", ".json", ".json5", ".css", ".scss",
  ".md", ".txt", ".yml", ".yaml", ".html", ".svg", ".xml", ".ttf",
];

const MASK_64 = (1n << 64n) - 1n;
const PRIME_64 = 1099511628211n;

/** 对字节流做 FNV-1a 64 位，返回 16 位小写十六进制 */
const hashBytes = (buffers) => {
  let hash = 14695981039346656037n;
  for (const buf of buffers) {
    for (let i = 0; i < buf.length; i += 1) {
      hash ^= BigInt(buf[i]);
      hash = (hash * PRIME_64) & MASK_64;
    }
  }
  return hash.toString(16).padStart(16, "0");
};

const toPosix = (p) => p.split(path.sep).join("/");

const isIgnored = (relPath) => {
  const parts = toPosix(relPath).split("/");
  if (parts.some((part) => IGNORE_SEGMENTS.includes(part))) return true;
  if (IGNORE_EXT.some((ext) => relPath.endsWith(ext))) return true;
  // build-info.json 自身不能参与计算，否则永远无法收敛
  if (toPosix(relPath) === OUTPUT) return true;
  return false;
};

/** 递归收集文件（相对 ROOT 的 posix 路径） */
const collect = (relDir, out) => {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return;
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    if (!isIgnored(relDir)) out.push(relDir);
    return;
  }
  if (!stat.isDirectory()) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      collect(childRel, out);
    } else if (entry.isFile() && !isIgnored(childRel)) {
      out.push(childRel);
    }
  }
};

const files = [];
for (const dir of SOURCE_DIRS) {
  collect(dir, files);
  // 目录本身是文件时（理论上不会）也兜住
  if (!files.includes(dir)) {
    const abs = path.join(ROOT, dir);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile() && !isIgnored(dir)) files.push(dir);
  }
}
for (const file of SOURCE_FILES) {
  if (fs.existsSync(path.join(ROOT, file)) && !isIgnored(file)) files.push(file);
}

// 排序保证跨平台、跨文件系统返回顺序一致
const unique = Array.from(new Set(files)).sort();

let byteSize = 0;
const chunks = [];
for (const rel of unique) {
  const abs = path.join(ROOT, rel);
  let buf;
  try {
    buf = fs.readFileSync(abs);
  } catch {
    continue;
  }
  // 文本文件统一 LF 后再哈希，保证 Windows(CRLF) 与 CI(Linux) 得到同一 buildId
  if (TEXT_EXT.some((ext) => rel.endsWith(ext))) {
    buf = Buffer.from(buf.toString("utf8").replace(/\r\n?/g, "\n"), "utf8");
  }
  byteSize += buf.length;
  // 路径参与哈希：新增/删除/重命名文件同样会改变 buildId
  chunks.push(Buffer.from(`${rel}\0`, "utf8"));
  chunks.push(buf);
}

const buildId = hashBytes(chunks);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = pkg.version || "0.0.0";

const info = {
  buildId,
  version,
  appVersion: version,
  builtAt: new Date().toISOString(),
  fileCount: unique.length,
  byteSize,
};

const mode = process.argv.includes("--check")
  ? "check"
  : process.argv.includes("--print")
    ? "print"
    : "write";

if (mode === "print") {
  process.stdout.write(`${buildId}\n`);
  process.exit(0);
}

/** 读取已有清单，用于「指纹未变则不重写」的判断 */
const readPrevious = () => {
  try {
    return JSON.parse(fs.readFileSync(OUTPUT_ABS, "utf8"));
  } catch {
    return null;
  }
};

if (mode === "check") {
  const previous = readPrevious();
  if (!previous || previous.buildId !== buildId) {
    console.error(
      `[build-info] 指纹已过期：文件记录 ${previous ? previous.buildId : "(缺失)"}，实际 ${buildId}`,
    );
    console.error("[build-info] 请运行 node scripts/writeBuildInfo.js 重新生成并提交");
    process.exit(1);
  }
  console.log(`[build-info] OK buildId=${buildId} files=${unique.length}`);
  process.exit(0);
}

// 指纹未变时保留原有 builtAt，避免每次构建都产生无意义的文件 diff
const previous = readPrevious();
const stableBuiltAt =
  previous && previous.buildId === buildId && previous.builtAt ? previous.builtAt : info.builtAt;
info.builtAt = stableBuiltAt;

fs.writeFileSync(OUTPUT_ABS, `${JSON.stringify(info, null, 2)}\n`, "utf8");
console.log(`[build-info] buildId=${buildId} version=${version} files=${unique.length} bytes=${byteSize}`);
