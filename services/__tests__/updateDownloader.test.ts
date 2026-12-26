/**
 * 分块续传下载引擎测试（v2.8.1 更新引擎 v3）。
 *
 * 用内存文件系统模拟 `react-native-blob-util`，逐条验证国内弱网下最关键的几个
 * 行为：
 *   1) 中断后重跑只补没下完的块（真正的断点续传）；
 *   2) 换源时保留已完成块；
 *   3) 换源时不再因为 ETag / Last-Modified 差异清空分块，只在资产总长度变化时丢弃；
 *   4) 单个分块失败时只对该块换源，已下好的分块全部保留；
 *   5) 镜像返回 HTML / 忽略 Range / 403 时判定为无效内容并换源；
 *   6) 多源并发聚合：两个可用源都会被用上，带宽叠加；
 *   7) 慢源（无响应）在很短时间内超时并被冷却，不再等 85 秒；
 *   8) SHA-256 校验通过才原子落盘，校验失败不会留下目标文件；
 *   9) 拼装完成的文件字节数与期望一致、顺序正确。
 *
 * 这些用例不访问网络，纯逻辑验证，可以在 CI 里稳定跑。
 */
import { createHash } from "crypto";

const sha256Of = (bytes: number[]): string =>
  createHash("sha256").update(Buffer.from(bytes)).digest("hex");

/** 测试用分块大小：故意取小值，让 10KB 的「安装包」分成 10 块 */
const TEST_CHUNK = 1000;
const TEST_TOTAL = 10000;

/** 极简内存 FS，模拟 blob-util 的 fs API 语义（含 cp 不覆盖的行为） */
class MemFS {
  files = new Map<string, number[]>();
  dirs = new Set<string>();
  /** 文本文件单独存放，避免和字节数组混用 */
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
    // 原生 RNBlobUtil.fs.unlink 对目录是**递归删除**，这里必须一致，
    // 否则「丢弃分块目录」在生产环境有效、在测试里却看不出效果。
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
    // 复刻原生行为：目标已存在则直接失败（不覆盖）
    if (this.files.has(dest)) throw new Error(`Destination file at '${dest}' already exists`);
    const data = this.files.get(src);
    if (!data) throw new Error(`Source file at path \`${src}\` does not exist`);
    this.files.set(dest, [...data]);
    return true;
  }
  async appendFile(dest: string, src: string, encoding?: string) {
    if (encoding !== "uri") throw new Error("test stub only supports uri append");
    const srcData = this.files.get(src);
    if (!srcData) throw new Error(`ENOENT source ${src}`);
    const existing = this.files.get(dest) ?? [];
    this.files.set(dest, [...existing, ...srcData]);
    return srcData.length;
  }
  /** 文本文件单独存放，避免和字节数组混用 */
  /** 文本文件单独存放，避免和字节数组混用 */
  async writeFile(path: string, content: string, encoding?: string) {
    if (encoding !== "utf8") throw new Error("test stub only supports utf8 write");
    this.texts.set(path, content);
    return true;
  }
  async readFile(path: string, encoding?: string) {
    if (encoding !== "utf8") throw new Error("test stub only supports utf8 read");
    const text = this.texts.get(path);
    if (text == null) throw new Error(`ENOENT: ${path}`);
    return text;
  }
}

type SourceMode =
  | "ok"
  | "html"
  | "always-fail"
  | "fail-second-block"
  | "fail-late-twice"
  | "ignore-range"
  | "hang"
  | "hang-once";

interface FakeBlobOptions {
  totalBytes: number;
  /** 每个 URL 的行为 */
  behavior: Record<string, SourceMode>;
  etagByUrl?: Record<string, string>;
  /** 指定 URL 对某些 Range 直接返回 403（模拟镜像限流 / 区间被拒），用于测分块级换源 */
  fatalRangeByUrl?: Record<string, Array<{ start: number; end: number }>>;
  fs: MemFS;
}

/** 构造一个假的 blob-util，行为可控，并记录每个源实际被要求下载了多少字节 */
function makeFakeBlob(opts: FakeBlobOptions) {
  const { totalBytes, behavior, etagByUrl = {}, fatalRangeByUrl = {}, fs } = opts;

  /** 每个源被实际传输（非探测）的字节数，用于验证「续传没有从 0 重来」 */
  const bytesServed = new Map<string, number>();
  /** 每个源被请求的 Range 数量 */
  const requestCount = new Map<string, number>();
  /** 失败一次后即恢复正常的源，记录是否已经失败过 */
  const failedOnce = new Set<string>();

  let tmpCounter = 0;

  /** 按绝对偏移填充字节，便于校验拼装顺序是否正确 */
  const bodyOf = (start: number, end: number): number[] => {
    const out: number[] = [];
    for (let i = start; i <= end; i += 1) out.push(i % 251);
    return out;
  };

  const fetchImpl = (url: string, headers: Record<string, string>) => {
    const mode = behavior[url] ?? "ok";
    const range = headers?.Range ?? headers?.range ?? "";
    const m = String(range).match(/bytes=(\d+)-(\d+)/);
    const isRange = m != null;
    const start = m ? parseInt(m[1], 10) : 0;
    const end = m ? parseInt(m[2], 10) : totalBytes - 1;
    // 探测请求（只取 1 字节）不计入「已传输」，否则会干扰续传断言
    const isProbe = isRange && start === 0 && end === 0;

    requestCount.set(url, (requestCount.get(url) ?? 0) + 1);

    if (mode === "always-fail") {
      return Promise.reject(new Error("Connection reset"));
    }

    if (mode === "hang" || (mode === "hang-once" && !failedOnce.has(url))) {
      if (mode === "hang-once") failedOnce.add(url);
      // 模拟「连上了但暂时不回数据」：可被 cancel() 中止；hang-once 仅第一次超时，之后恢复正常
      let rejectFn: (err: Error) => void = () => undefined;
      const pending: any = new Promise((_, reject) => {
        rejectFn = reject;
      });
      pending.cancel = () => rejectFn(new Error("canceled"));
      return pending;
    }

    const fatalRanges = fatalRangeByUrl[url] ?? [];
    if (isRange && !isProbe && fatalRanges.some((r) => r.start === start && r.end === end)) {
      return Promise.resolve({
        info: () => ({
          status: 403,
          headers: { "content-type": "text/plain" },
        }),
        path: () => {
          tmpCounter += 1;
          const p = `/tmp/raw_${tmpCounter}`;
          fs.files.set(p, []);
          return p;
        },
        flush: () => undefined,
      });
    }

    if (mode === "fail-second-block" && isRange && !isProbe && !failedOnce.has(url)) {
      failedOnce.add(url);
      return Promise.reject(new Error("Connection reset"));
    }

    // 尾段某一块连续失败两次（模拟下载到 ~88% 时最后几块超时/断流）：第一次失败后
    // 该源进入瞬断冷却，整轮被中止；下载器应清冷却并自动进入下一轮续传未完成分块
    if (mode === "fail-late-twice" && isRange && !isProbe && start === 6000) {
      const fails = (globalThis as any).__lateFailCount ?? 0;
      if (fails < 2) {
        (globalThis as any).__lateFailCount = fails + 1;
        return Promise.reject(new Error("Connection reset"));
      }
    }

    if (mode === "html") {
      const body = new Array(512).fill(60);
      if (!isProbe) bytesServed.set(url, (bytesServed.get(url) ?? 0) + body.length);
      return Promise.resolve({
        info: () => ({
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "content-length": "512" },
        }),
        path: () => {
          tmpCounter += 1;
          const p = `/tmp/raw_${tmpCounter}`;
          fs.files.set(p, body);
          return p;
        },
        flush: () => undefined,
      });
    }

    const body = bodyOf(start, Math.min(end, totalBytes - 1));
    if (!isProbe) bytesServed.set(url, (bytesServed.get(url) ?? 0) + body.length);

    /**
     * ignore-range：模拟「无视 Range、永远返回 200 整包」的镜像。
     * 探测请求仍正常回 206（否则会被探测阶段就判死，测不到分块阶段的行为）。
     */
    if (mode === "ignore-range" && isRange && !isProbe) {
      const whole = bodyOf(0, totalBytes - 1);
      return Promise.resolve({
        info: () => ({
          status: 200,
          headers: {
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(whole.length),
            etag: etagByUrl[url] ?? "etag-A",
          },
        }),
        path: () => {
          tmpCounter += 1;
          const p = `/tmp/raw_${tmpCounter}`;
          fs.files.set(p, whole);
          return p;
        },
        flush: () => undefined,
      });
    }

    return Promise.resolve({
      info: () => ({
        status: isRange ? 206 : 200,
        headers: {
          "content-type": "application/vnd.android.package-archive",
          "content-length": String(body.length),
          "content-range": isRange ? `bytes ${start}-${end}/${totalBytes}` : "",
          etag: etagByUrl[url] ?? "etag-A",
        },
      }),
      path: () => {
        tmpCounter += 1;
        const p = `/tmp/raw_${tmpCounter}`;
        fs.files.set(p, body);
        return p;
      },
      flush: () => undefined,
    });
  };

  const blob: any = {
    config: () => blob,
    fetch: (_method: string, url: string, headers: Record<string, string>) =>
      fetchImpl(url, headers ?? {}),
    fs: {
      exists: (p: string) => fs.exists(p),
      mkdir: (p: string) => fs.mkdir(p),
      ls: (p: string) => fs.ls(p),
      stat: (p: string) => fs.stat(p),
      unlink: (p: string) => fs.unlink(p),
      cp: (a: string, b: string) => fs.cp(a, b),
      appendFile: (d: string, s: string, e?: string) => fs.appendFile(d, s, e),
      writeFile: (p: string, c: string, e?: string) => fs.writeFile(p, c, e),
      readFile: (p: string, e?: string) => fs.readFile(p, e),
      hash: async (p: string, algorithm: string) => {
        const data = fs.files.get(p);
        if (!data) throw new Error(`ENOENT: ${p}`);
        if (algorithm !== "sha256") throw new Error("unsupported algorithm");
        return createHash("sha256").update(Buffer.from(data)).digest("hex");
      },
    },
  };

  return { blob, bytesServed, requestCount };
}

const TARGET = "file:///doc/target.apk";
const TARGET_PATH = "/doc/target.apk";

/** 让 downloader 使用假 blob-util 加载一份新实例（清掉模块级状态） */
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

describe("分块续传下载", () => {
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

  it("完整下载：字节数正确、内容按偏移顺序拼装", async () => {
    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: { "u://a": "ok" }, fs });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(result.usedUrl).toBe("u://a");

    const written = fs.files.get(TARGET_PATH);
    expect(written).toHaveLength(TEST_TOTAL);
    // 逐字节校验顺序：拼错块会导致整体错位，这里一眼就能发现
    expect(written).toEqual(Array.from({ length: TEST_TOTAL }, (_, i) => i % 251));

    // 分块目录用完即清，不残留
    expect(fs.files.has(`${TARGET_PATH}.chunks`)).toBe(false);
  });

  it("进度回调单调不减，且最终到 100%", async () => {
    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: { "u://a": "ok" }, fs });
    const { downloadAsset } = loadDownloader(blob);

    const percents: number[] = [];
    await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      onProgress: (d) => percents.push(d.percent),
    });

    expect(percents.length).toBeGreaterThanOrEqual(2);
    expect(percents[percents.length - 1]).toBe(100);
    for (let i = 1; i < percents.length; i += 1) {
      expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
    }
  });

  it("已存在的完整分块会被跳过（真断点续传，不从 0 重来）", async () => {
    // 预置前 6 块（6000 字节），模拟「上次下到 60% 被中断」
    const chunkDir = `${TARGET_PATH}.chunks`;
    fs.dirs.add(chunkDir);
    for (let i = 0; i < 6; i += 1) {
      const start = i * TEST_CHUNK;
      const end = start + TEST_CHUNK - 1;
      fs.files.set(
        `${chunkDir}/${String(i).padStart(6, "0")}.part`,
        Array.from({ length: TEST_CHUNK }, (_, k) => (start + k) % 251)
      );
      void end;
    }

    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    // 关键断言：只补了后 4 块，没有从 0 重下
    expect(bytesServed.get("u://a")).toBe(TEST_TOTAL - 6 * TEST_CHUNK);

    const written = fs.files.get(TARGET_PATH);
    expect(written).toEqual(Array.from({ length: TEST_TOTAL }, (_, i) => i % 251));
  });

  it("不完整的残留分块会被删除重下，不会污染结果", async () => {
    const chunkDir = `${TARGET_PATH}.chunks`;
    fs.dirs.add(chunkDir);
    // 第 0 块只有一半字节
    fs.files.set(`${chunkDir}/000000.part`, new Array(500).fill(9));

    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: { "u://a": "ok" }, fs });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("单源中途失败后可再试成功（同一源重试仍然有效）", async () => {
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://flaky": "fail-second-block", "u://ok": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://flaky", "u://ok"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    // 换源后仍然完成；已下块被复用，所以两源合计不会超过总长太多
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("镜像返回 HTML 时判定为无效内容并换源", async () => {
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://html": "html", "u://ok": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://html", "u://ok"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.usedUrl).toBe("u://ok");
    expect(result.bytes).toBe(TEST_TOTAL);
  });

  it("跨源 ETag 不同但资产总长一致时保留旧分块，不再从 0 重下（v2.8.1 修复）", async () => {
    /**
     * 旧实现把 ETag / Last-Modified 当资产指纹：不同镜像透传的头天然不同，
     * 换源就会清空已下分块、从 0 重来，界面进度却停在 99% —— 用户看到的就是
     * 「每次更新都卡在 99%」。现在只按总长度判断版本，换源继续续传。
     */
    const chunkDir = `${TARGET_PATH}.chunks`;
    fs.dirs.add(chunkDir);
    for (let i = 0; i < 5; i += 1) {
      const start = i * TEST_CHUNK;
      fs.files.set(
        `${chunkDir}/${String(i).padStart(6, "0")}.part`,
        Array.from({ length: TEST_CHUNK }, (_, k) => (start + k) % 251)
      );
    }
    // 旧版本落盘的指纹格式（etag|size），尾部长度与当前资产一致
    fs.texts.set(`${chunkDir}/fingerprint.meta`, "etag-OLD|10000");

    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://b": "ok" },
      etagByUrl: { "u://a": "etag-OLD", "u://b": "etag-NEW" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://b"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.usedUrl).toBe("u://b");
    expect(result.bytes).toBe(TEST_TOTAL);
    // 关键断言：ETag 不同也不清空，只补后 5 块
    expect(bytesServed.get("u://b")).toBe(TEST_TOTAL - 5 * TEST_CHUNK);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
    expect(fs.texts.has(`${chunkDir}/fingerprint.meta`)).toBe(false);
  });

  it("落盘分块来自不同总长的旧资产时丢弃，避免拼出跨版本坏包", async () => {
    const chunkDir = `${TARGET_PATH}.chunks`;
    fs.dirs.add(chunkDir);
    for (let i = 0; i < 5; i += 1) {
      fs.files.set(`${chunkDir}/${String(i).padStart(6, "0")}.part`, new Array(TEST_CHUNK).fill(7));
    }
    // 旧记录的总长是 20000，与当前资产 10000 不一致 → 必须丢弃
    fs.texts.set(`${chunkDir}/fingerprint.meta`, "etag-OLD|20000");

    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://b": "ok" },
      etagByUrl: { "u://a": "etag-OLD", "u://b": "etag-NEW" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://b"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
    expect(fs.texts.has(`${chunkDir}/fingerprint.meta`)).toBe(false);
  });

  it("指纹一致时保留旧分块继续续传（不必要地重下等于白费流量）", async () => {
    const chunkDir = `${TARGET_PATH}.chunks`;
    fs.dirs.add(chunkDir);
    for (let i = 0; i < 5; i += 1) {
      const start = i * TEST_CHUNK;
      fs.files.set(
        `${chunkDir}/${String(i).padStart(6, "0")}.part`,
        Array.from({ length: TEST_CHUNK }, (_, k) => (start + k) % 251)
      );
    }
    fs.texts.set(`${chunkDir}/fingerprint.meta`, "etag-A|10000");

    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(bytesServed.get("u://a")).toBe(TEST_TOTAL - 5 * TEST_CHUNK);
  });

  it("全部源都失败时抛出错误，并带分类明细", async () => {
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://h1": "html", "u://h2": "always-fail" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    await expect(
      downloadAsset({
        urls: ["u://h1", "u://h2"],
        targetUri: TARGET,
        expectedBytes: TEST_TOTAL,
        chunkSize: TEST_CHUNK,
      })
    ).rejects.toBeTruthy();

    await downloadAsset({
      urls: ["u://h1", "u://h2"],
      targetUri: `${TARGET}2`,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    }).catch((e: any) => {
      expect(Array.isArray(e.failures)).toBe(true);
      expect(e.failures.length).toBe(2);
      expect(e.failures[0].kind).toBe("invalid-content");
    });
  });

  it("没有可用地址时立即失败", async () => {
    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: {}, fs });
    const { downloadAsset } = loadDownloader(blob);

    await expect(
      downloadAsset({ urls: [], targetUri: TARGET, expectedBytes: TEST_TOTAL })
    ).rejects.toThrow("没有可用的下载地址");
  });

  it("单块失败后会在同源就地重试，不立刻放弃整个源", async () => {
    /**
     * 弱网下 TCP reset 是常态。若每次抖动都抛给外层换源，用户看到的就是
     * 「进度反复回退、更新老是中断」。这里断言：同一源内重试即可完成。
     * 10 块 + 首次失败后的 1 次重试 = 11 次请求（v3 无独立探测阶段）。
     */
    const { blob, requestCount } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "fail-second-block" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.usedUrl).toBe("u://a");
    expect(result.bytes).toBe(TEST_TOTAL);
    // 失败那一块被重试：请求数 = 10 块 + 1 次失败重试
    expect(requestCount.get("u://a")).toBe(11);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("镜像忽略 Range（返回 200 整包）时不会错位拼接", async () => {
    /**
     * 部分镜像会忽略 Range 直接返回整个文件。若把它当成「这一块」保存，
     * 拼接结果必然错位、装包时报解析失败。这里断言这种源会被判死并换源，
     * 最终文件来自正常的 Range 源。
     */
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://noRange": "ignore-range", "u://ok": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://noRange", "u://ok"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.usedUrl).toBe("u://ok");
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("单个分块在某源被拒（403）时只对该块换源，已下分块全部保留", async () => {
    /**
     * 弱网下镜像经常对某个区间限流。旧实现一块失败就判整源失败并重新遍历，
     * 换源还可能清空分块。现在应立刻停用坏源，只补缺的块，总下载量不重复。
     */
    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "ok", "u://b": "ok" },
      // 第 3 块（偏移 2000-2999）在源 A 上被 403 拒绝
      fatalRangeByUrl: { "u://a": [{ start: 2000, end: 2999 }] },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a", "u://b"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    // 不会因为一个块失败就整包重下：两个源合计传输恰好等于总长
    const servedA = bytesServed.get("u://a") ?? 0;
    const servedB = bytesServed.get("u://b") ?? 0;
    expect(servedA + servedB).toBe(TEST_TOTAL);
    expect(servedB).toBeGreaterThan(0);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
    expect(["u://a", "u://b"]).toContain(result.usedUrl);
  });

  it("死源失败后立即冷却，不会每个分块都去重试它（避免 0% 长时间干等）", async () => {
    const { blob, requestCount } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://dead": "always-fail", "u://ok": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://dead", "u://ok"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.usedUrl).toBe("u://ok");
    // v3 没有独立探测阶段：死源只在最初并发占槽时被尝试（≤ 单源在途上限 3 次），
    // 之后被冷却，后续 10 个分块全部走可用源。
    const deadRequests = requestCount.get("u://dead") ?? 0;
    expect(deadRequests).toBeGreaterThan(0);
    expect(deadRequests).toBeLessThanOrEqual(3);
    expect(deadRequests).toBeLessThan(10);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("多源并发聚合：两个可用源都会被用上，总传输量不重复", async () => {
    /**
     * 镜像普遍按单连接 / 单 IP 限速。v3 让 6 个 worker 按实测吞吐在多个源之间
     * 分配，而不是把全部并发压在一个「首选源」上。
     */
    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "ok", "u://b": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const result = await downloadAsset({
      urls: ["u://a", "u://b"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    const servedA = bytesServed.get("u://a") ?? 0;
    const servedB = bytesServed.get("u://b") ?? 0;
    expect(servedA).toBeGreaterThan(0);
    expect(servedB).toBeGreaterThan(0);
    expect(servedA + servedB).toBe(TEST_TOTAL);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("多镜像首次下载：未证明的死镜像最多各占 1 路探测，主源成功一块后立即独占并发", async () => {
    /**
     * 真实场景：Pages 主源 + 多个国内加速镜像，其中大多数镜像已失效。
     * 旧调度把 6 路并发平均分给前 3 个源，主源只拿到 2 路，其余 4 路要等
     * 12 秒超时；现在主源成功一块后立刻证明可用，后续分块全部走主源，
     * 死镜像各只探测 1 路，不影响主源吞吐。
     */
    const behavior: Record<string, SourceMode> = { "u://pages": "ok" };
    for (let i = 1; i <= 5; i += 1) behavior[`u://dead${i}`] = "always-fail";
    const { blob, bytesServed, requestCount } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior,
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const startedAt = Date.now();
    const result = await downloadAsset({
      urls: ["u://pages", ...Object.keys(behavior).filter((u) => u !== "u://pages")],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      concurrency: 4,
    });
    const elapsed = Date.now() - startedAt;

    expect(result.usedUrl).toBe("u://pages");
    expect(bytesServed.get("u://pages")).toBe(TEST_TOTAL);
    for (let i = 1; i <= 5; i += 1) {
      // 每个死镜像最多：首次探测 1 次 + 同源瞬断重试 1 次
      expect(requestCount.get(`u://dead${i}`) ?? 0).toBeLessThanOrEqual(2);
    }
    expect(elapsed).toBeLessThan(3000);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("慢源（连上后无响应）在短超时后被冷却并换源，不会拖满整轮下载", async () => {
    const { blob, bytesServed } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://slow": "hang", "u://fast": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const startedAt = Date.now();
    const result = await downloadAsset({
      urls: ["u://slow", "u://fast"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      chunkTimeoutMs: 80,
    });
    const elapsed = Date.now() - startedAt;

    expect(result.usedUrl).toBe("u://fast");
    expect(result.bytes).toBe(TEST_TOTAL);
    // 慢源被超时判死，整包只从快源下载
    expect(bytesServed.get("u://fast")).toBe(TEST_TOTAL);
    expect(bytesServed.get("u://slow") ?? 0).toBe(0);
    // 80ms 超时 × 少量并发槽位，远小于旧实现 85 秒的单块超时
    expect(elapsed).toBeLessThan(3000);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
  });

  it("未证明源首次超时只做本地短避让，不写 90 秒持久冷却、能重探成功完成整包", async () => {
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://slow-start": "hang-once" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const startedAt = Date.now();
    const result = await downloadAsset({
      urls: ["u://slow-start"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      chunkTimeoutMs: 100,
      concurrency: 2,
    });
    const { getSourceHealthSnapshot } = require("@/services/updateSources");

    // 首探超时后该源没有被持久冷却 90 秒，短暂本地避让后即被重新尝试并成功
    expect(result.bytes).toBe(TEST_TOTAL);
    expect(result.usedUrl).toBe("u://slow-start");
    expect(getSourceHealthSnapshot()["slow-start"]?.cooldownUntil ?? 0).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(8000);
  });

  it("默认分块与并发配置适配国内 15~35KB/s 单连接镜像", () => {
    const mod = loadDownloader({});
    expect(mod.CHUNK_SIZE).toBe(128 * 1024);
    expect(mod.DOWNLOAD_CONCURRENCY).toBeGreaterThanOrEqual(8);
  });

  it("SHA-256 校验通过后才原子落盘", async () => {
    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: { "u://a": "ok" }, fs });
    const { downloadAsset } = loadDownloader(blob);
    const expected = sha256Of(Array.from({ length: TEST_TOTAL }, (_, i) => i % 251));

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      expectedSha256: expected,
      chunkSize: TEST_CHUNK,
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
    // 临时拼装文件已被替换掉，不残留
    expect(fs.files.has(`${TARGET_PATH}.assembling`)).toBe(false);
  });

  it("SHA-256 不匹配时拒绝落盘并标记 verifyFailed，目标路径不被污染", async () => {
    const { blob } = makeFakeBlob({ totalBytes: TEST_TOTAL, behavior: { "u://a": "ok" }, fs });
    const { downloadAsset } = loadDownloader(blob);

    await expect(
      downloadAsset({
        urls: ["u://a"],
        targetUri: TARGET,
        expectedBytes: TEST_TOTAL,
        expectedSha256: "0".repeat(64),
        chunkSize: TEST_CHUNK,
      })
    ).rejects.toMatchObject({ verifyFailed: true });

    expect(fs.files.has(TARGET_PATH)).toBe(false);
    expect(fs.files.has(`${TARGET_PATH}.assembling`)).toBe(false);
  });

  it("尾段分块连续失败后清瞬断冷却并自动进入下一轮续传，不会停在中间进度", async () => {
    (globalThis as any).__lateFailCount = 0;
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://a": "fail-late-twice" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);
    const percents: number[] = [];

    const result = await downloadAsset({
      urls: ["u://a"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      concurrency: 2,
      onProgress: (d) => percents.push(d.percent),
    });

    expect(result.bytes).toBe(TEST_TOTAL);
    expect(fs.files.get(TARGET_PATH)).toEqual(
      Array.from({ length: TEST_TOTAL }, (_, i) => i % 251)
    );
    // 过程中出现过头段进度（>0）且最终到达 100%，没有卡在中间百分比中断
    expect(percents.some((p) => p >= 30 && p < 100)).toBe(true);
    expect(percents[percents.length - 1]).toBe(100);
    (globalThis as any).__lateFailCount = 0;
  });

  it("进度回调不会因为换源 / 重试而倒退", async () => {
    const { blob } = makeFakeBlob({
      totalBytes: TEST_TOTAL,
      behavior: { "u://bad": "fail-second-block", "u://ok": "ok" },
      fs,
    });
    const { downloadAsset } = loadDownloader(blob);

    const percents: number[] = [];
    await downloadAsset({
      urls: ["u://bad", "u://ok"],
      targetUri: TARGET,
      expectedBytes: TEST_TOTAL,
      chunkSize: TEST_CHUNK,
      onProgress: (d) => percents.push(d.percent),
    });

    for (let i = 1; i < percents.length; i += 1) {
      expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
    }
  });
});
