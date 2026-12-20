/**
 * 增量下载执行器测试（v2.8.1）。
 *
 * 用内存文件系统 + 假 Range 服务器验证：
 *   1) 只下载发生变化的分块，未变分块从本地基包 slice 复用；
 *   2) 拼装结果逐字节等于新安装包；
 *   3) 变化分块在某源失败（403）时自动换源，只补该块；
 *   4) 上次中断留下的分块会被续用（不重复下载）；
 *   5) 没有基包 / 基包大小不符时退回全部按 Range 下载，仍能正确拼装。
 */
import type { DeltaManifest } from "@/services/updateDelta";
import { DELTA_ALGO, DELTA_SCHEMA } from "@/services/updateDelta";

const TARGET = "file:///doc/new.apk";
const TARGET_PATH = "/doc/new.apk";
const BASE = "file:///doc/old.apk";
const BASE_PATH = "/doc/old.apk";

class MemFS {
  files = new Map<string, number[]>();
  dirs = new Set<string>();
  texts = new Map<string, string>();

  async exists(path: string) {
    return this.files.has(path) || this.dirs.has(path) || this.texts.has(path);
  }
  async mkdir(path: string) {
    this.dirs.add(path);
  }
  async ls(path: string) {
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const names = new Set<string>();
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length);
        if (!rest.includes("/")) names.add(rest);
      }
    }
    return Array.from(names);
  }
  async stat(path: string) {
    const data = this.files.get(path);
    if (!data) throw new Error(`ENOENT: ${path}`);
    return { size: data.length, path, type: "file", lastModified: 0 };
  }
  async unlink(path: string) {
    this.files.delete(path);
    this.texts.delete(path);
    this.dirs.delete(path);
    const prefix = path.endsWith("/") ? path : `${path}/`;
    for (const key of Array.from(this.files.keys())) {
      if (key.startsWith(prefix)) this.files.delete(key);
    }
    for (const key of Array.from(this.texts.keys())) {
      if (key.startsWith(prefix)) this.texts.delete(key);
    }
    for (const key of Array.from(this.dirs)) {
      if (key === path || key.startsWith(prefix)) this.dirs.delete(key);
    }
  }
  async cp(src: string, dest: string) {
    if (this.files.has(dest)) throw new Error(`Destination exists: ${dest}`);
    const data = this.files.get(src);
    if (!data) throw new Error(`ENOENT src: ${src}`);
    this.files.set(dest, [...data]);
    return true;
  }
  async appendFile(dest: string, src: string, encoding?: string) {
    if (encoding !== "uri") throw new Error("only uri append supported");
    const srcData = this.files.get(src);
    if (!srcData) throw new Error(`ENOENT source ${src}`);
    const existing = this.files.get(dest) ?? [];
    this.files.set(dest, [...existing, ...srcData]);
    return srcData.length;
  }
  async slice(src: string, dest: string, start: number, end: number) {
    const data = this.files.get(src);
    if (!data) throw new Error(`ENOENT: ${src}`);
    // 与 react-native-blob-util 一致：end 为排他上界
    this.files.set(dest, data.slice(start, end));
    return dest;
  }
  async writeFile(path: string, content: string, encoding?: string) {
    if (encoding !== "utf8") throw new Error("only utf8 write");
    this.texts.set(path, content);
    return true;
  }
  async readFile(path: string, encoding?: string) {
    if (encoding !== "utf8") throw new Error("only utf8 read");
    const text = this.texts.get(path);
    if (text == null) throw new Error(`ENOENT: ${path}`);
    return text;
  }
}

interface FakeOptions {
  /** 每个候选源实际提供的完整新安装包字节 */
  bytesByUrl: Record<string, number[]>;
  /** 某些源对这些区间返回 403 */
  forbiddenRanges?: Record<string, Array<{ start: number; end: number }>>;
  fs: MemFS;
}

function makeFakeBlob(options: FakeOptions) {
  const { bytesByUrl, forbiddenRanges = {}, fs } = options;
  const bytesServed = new Map<string, number>();
  const requestCount = new Map<string, number>();
  let tmpCounter = 0;

  const fetchImpl = (url: string, headers: Record<string, string>) => {
    const data = bytesByUrl[url];
    if (!data) return Promise.reject(new Error("Unable to resolve host"));
    const range = headers?.Range ?? headers?.range ?? "";
    const m = String(range).match(/bytes=(\d+)-(\d+)/);
    requestCount.set(url, (requestCount.get(url) ?? 0) + 1);
    if (!m) {
      return Promise.resolve({
        info: () => ({
          status: 200,
          headers: { "content-type": "application/vnd.android.package-archive", "content-length": String(data.length) },
        }),
        path: () => {
          tmpCounter += 1;
          const p = `/tmp/full_${tmpCounter}`;
          fs.files.set(p, [...data]);
          return p;
        },
        flush: () => undefined,
      });
    }
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), data.length - 1);
    const isProbe = start === 0 && end === 0;
    const forbidden = forbiddenRanges[url] ?? [];
    if (!isProbe && forbidden.some((r) => r.start === start && r.end === end)) {
      return Promise.resolve({
        info: () => ({ status: 403, headers: { "content-type": "text/plain" } }),
        path: () => {
          tmpCounter += 1;
          const p = `/tmp/err_${tmpCounter}`;
          fs.files.set(p, []);
          return p;
        },
        flush: () => undefined,
      });
    }
    const body = data.slice(start, end + 1);
    if (!isProbe) bytesServed.set(url, (bytesServed.get(url) ?? 0) + body.length);
    return Promise.resolve({
      info: () => ({
        status: 206,
        headers: {
          "content-type": "application/vnd.android.package-archive",
          "content-length": String(body.length),
          "content-range": `bytes ${start}-${end}/${data.length}`,
        },
      }),
      path: () => {
        tmpCounter += 1;
        const p = `/tmp/part_${tmpCounter}`;
        fs.files.set(p, body);
        return p;
      },
      flush: () => undefined,
    });
  };

  const blob: any = {
    config: () => blob,
    fetch: (_method: string, url: string, headers: Record<string, string>) => fetchImpl(url, headers ?? {}),
    fs: {
      exists: (p: string) => fs.exists(p),
      mkdir: (p: string) => fs.mkdir(p),
      ls: (p: string) => fs.ls(p),
      stat: (p: string) => fs.stat(p),
      unlink: (p: string) => fs.unlink(p),
      cp: (a: string, b: string) => fs.cp(a, b),
      appendFile: (d: string, s: string, e?: string) => fs.appendFile(d, s, e),
      slice: (s: string, d: string, a: number, b: number) => fs.slice(s, d, a, b),
      writeFile: (p: string, c: string, e?: string) => fs.writeFile(p, c, e),
      readFile: (p: string, e?: string) => fs.readFile(p, e),
    },
  };
  return { blob, bytesServed, requestCount };
}

function loadDownloader(blob: any) {
  jest.doMock("react-native-blob-util", () => ({ __esModule: true, default: blob }));
  jest.doMock("expo-file-system", () => ({
    documentDirectory: "file:///doc/",
    getInfoAsync: async () => ({ exists: false, size: 0 }),
    deleteAsync: async () => undefined,
  }));
  jest.doMock("@/utils/Logger", () => ({
    __esModule: true,
    default: { withTag: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) },
  }));
  return require("@/services/updateDownloader") as typeof import("@/services/updateDownloader");
}

/** 生成指定种子/长度的字节序列 */
function bytes(seed: number, len: number): number[] {
  const out: number[] = [];
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < len; i += 1) {
    state = (state * 1103515245 + 12345) >>> 0;
    out.push((state >>> 16) & 0xff);
  }
  return out;
}

const chunkA = bytes(1, 400);
const chunkB = bytes(2, 400);
const chunkC = bytes(3, 400);
const chunkD = bytes(4, 350); // 变化后的新分块

const BASE_MANIFEST: DeltaManifest = {
  schema: DELTA_SCHEMA,
  algo: DELTA_ALGO,
  asset: "ZTV-v2.8.1-android.apk",
  version: "2.8.1",
  buildId: "oldbuild",
  size: 1200,
  chunks: [
    { o: 0, l: 400, h: "hashA" },
    { o: 400, l: 400, h: "hashB" },
    { o: 800, l: 400, h: "hashC" },
  ],
};

const NEW_MANIFEST: DeltaManifest = {
  schema: DELTA_SCHEMA,
  algo: DELTA_ALGO,
  asset: "ZTV-v2.8.1-android.apk",
  version: "2.8.1",
  buildId: "newbuild",
  size: 1150,
  chunks: [
    { o: 0, l: 400, h: "hashA" },
    { o: 400, l: 350, h: "hashD" },
    { o: 750, l: 400, h: "hashC" },
  ],
};

const OLD_FILE = [...chunkA, ...chunkB, ...chunkC];
const NEW_FILE = [...chunkA, ...chunkD, ...chunkC];

describe("downloadDeltaAsset（增量下载）", () => {
  let fs: MemFS;

  beforeEach(() => {
    fs = new MemFS();
    jest.resetModules();
  });

  afterEach(() => {
    jest.dontMock("react-native-blob-util");
    jest.dontMock("expo-file-system");
    jest.dontMock("@/utils/Logger");
  });

  it("只下载变化分块，未变分块从本地基包复用，拼装结果逐字节正确", async () => {
    fs.files.set(BASE_PATH, [...OLD_FILE]);
    const { blob, bytesServed } = makeFakeBlob({ bytesByUrl: { "u://new": NEW_FILE }, fs });
    const { downloadDeltaAsset } = loadDownloader(blob);

    const percents: number[] = [];
    const result = await downloadDeltaAsset({
      urls: ["u://new"],
      targetUri: TARGET,
      manifest: NEW_MANIFEST,
      base: { uri: BASE, manifest: BASE_MANIFEST },
      onProgress: (detail) => percents.push(detail.percent),
    });

    // 只下载了 350 字节的变化分块（整包 1150 字节）
    expect(bytesServed.get("u://new")).toBe(350);
    expect(result.bytes).toBe(1150);
    expect(result.delta).toEqual({
      totalBytes: 1150,
      reusedBytes: 800,
      downloadedBytes: 350,
      totalChunks: 3,
      reusedChunks: 2,
      downloadedChunks: 1,
    });
    expect(fs.files.get(TARGET_PATH)).toEqual(NEW_FILE);
    // 临时目录用完即清
    expect(fs.dirs.has(`${TARGET_PATH}.delta`)).toBe(false);
    expect(percents[percents.length - 1]).toBe(100);
    for (let i = 1; i < percents.length; i += 1) {
      expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
    }
  });

  it("变化分块在首选源被 403 拒绝时自动换源，只补这一块", async () => {
    fs.files.set(BASE_PATH, [...OLD_FILE]);
    const { blob, bytesServed } = makeFakeBlob({
      bytesByUrl: { "u://bad": NEW_FILE, "u://good": NEW_FILE },
      forbiddenRanges: { "u://bad": [{ start: 400, end: 749 }] },
      fs,
    });
    const { downloadDeltaAsset } = loadDownloader(blob);

    const result = await downloadDeltaAsset({
      urls: ["u://bad", "u://good"],
      targetUri: TARGET,
      manifest: NEW_MANIFEST,
      base: { uri: BASE, manifest: BASE_MANIFEST },
    });

    expect(result.bytes).toBe(1150);
    expect(fs.files.get(TARGET_PATH)).toEqual(NEW_FILE);
    // good 源只被下载了那 350 字节的变化分块
    expect(bytesServed.get("u://good")).toBe(350);
  });

  it("上次增量中断留下的完整分块会被直接续用，不再重复下载", async () => {
    fs.files.set(BASE_PATH, [...OLD_FILE]);
    // 模拟上次已下好变化分块（第 2 块，索引 1）
    fs.dirs.add(`${TARGET_PATH}.delta`);
    fs.files.set(`${TARGET_PATH}.delta/000001.part`, [...chunkD]);
    const { blob, bytesServed } = makeFakeBlob({ bytesByUrl: { "u://new": NEW_FILE }, fs });
    const { downloadDeltaAsset } = loadDownloader(blob);

    const result = await downloadDeltaAsset({
      urls: ["u://new"],
      targetUri: TARGET,
      manifest: NEW_MANIFEST,
      base: { uri: BASE, manifest: BASE_MANIFEST },
    });

    expect(result.bytes).toBe(1150);
    // 所需的两块都已在本地（一块来自基包复用，一块来自上次残留）→ 一次网络请求都没发
    expect(bytesServed.get("u://new") ?? 0).toBe(0);
    expect(fs.files.get(TARGET_PATH)).toEqual(NEW_FILE);
  });

  it("没有可用基包时全部按 Range 下载，仍能正确拼装并标注下载量", async () => {
    const { blob, bytesServed } = makeFakeBlob({ bytesByUrl: { "u://new": NEW_FILE }, fs });
    const { downloadDeltaAsset } = loadDownloader(blob);

    const result = await downloadDeltaAsset({
      urls: ["u://new"],
      targetUri: TARGET,
      manifest: NEW_MANIFEST,
      base: null,
    });

    expect(bytesServed.get("u://new")).toBe(1150);
    expect(result.delta?.reusedBytes).toBe(0);
    expect(result.delta?.downloadedBytes).toBe(1150);
    expect(fs.files.get(TARGET_PATH)).toEqual(NEW_FILE);
  });

  it("基包文件体积与清单不符时不被信任，对应分块改为下载", async () => {
    // 基包文件被截断（体积不是 1200）→ 不能复用
    fs.files.set(BASE_PATH, [...OLD_FILE].slice(0, 900));
    const { blob, bytesServed } = makeFakeBlob({ bytesByUrl: { "u://new": NEW_FILE }, fs });
    const { downloadDeltaAsset } = loadDownloader(blob);

    const result = await downloadDeltaAsset({
      urls: ["u://new"],
      targetUri: TARGET,
      manifest: NEW_MANIFEST,
      base: { uri: BASE, manifest: BASE_MANIFEST },
    });

    expect(result.delta?.reusedChunks).toBe(0);
    expect(bytesServed.get("u://new")).toBe(1150);
    expect(fs.files.get(TARGET_PATH)).toEqual(NEW_FILE);
  });

  it("所有源都不可用且需要下载分块时抛错，供上层退回整包下载", async () => {
    fs.files.set(BASE_PATH, [...OLD_FILE]);
    const { blob } = makeFakeBlob({ bytesByUrl: {}, fs });
    const { downloadDeltaAsset } = loadDownloader(blob);

    await expect(
      downloadDeltaAsset({
        urls: ["u://missing"],
        targetUri: TARGET,
        manifest: NEW_MANIFEST,
        base: { uri: BASE, manifest: BASE_MANIFEST },
      })
    ).rejects.toBeTruthy();
  });
});
