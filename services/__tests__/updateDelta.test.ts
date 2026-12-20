/**
 * 增量更新清单与差异规划（v2.8.1）。
 *
 * 覆盖：
 *  - 清单校验：合法清单通过，缺块 / 重叠 / 版本不符 / 算法不符一律拒绝；
 *  - 差异规划：按「摘要 + 长度」复用未变分块，只标出变化分块；
 *  - CI 脚本端到端：同一文件中间插入内容后重新生成清单，绝大多数分块可复用。
 */
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import {
  DELTA_ALGO,
  DELTA_SCHEMA,
  DeltaManifest,
  formatDeltaBytes,
  parseDeltaManifest,
  planDeltaUpdate,
} from "@/services/updateDelta";

/** 构造一个合法的测试清单：每块长度由 lens 指定，摘要由种子生成 */
function makeManifest(
  lens: number[],
  seed = 0,
  overrides: Partial<DeltaManifest> = {},
): DeltaManifest {
  let offset = 0;
  const chunks = lens.map((l, i) => {
    const chunk = { o: offset, l, h: `hash-${seed}-${i}-abcdef123456` };
    offset += l;
    return chunk;
  });
  return {
    schema: DELTA_SCHEMA,
    algo: DELTA_ALGO,
    asset: "ZTV-v2.8.1-android.apk",
    version: "2.8.1",
    buildId: "build123",
    size: offset,
    chunks,
    ...overrides,
  };
}

describe("parseDeltaManifest（清单校验）", () => {
  it("合法清单通过并返回规范化对象", () => {
    const manifest = makeManifest([100, 200, 300]);
    const parsed = parseDeltaManifest(JSON.parse(JSON.stringify(manifest)), {
      asset: "ZTV-v2.8.1-android.apk",
      version: "2.8.1",
      size: 600,
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.chunks).toHaveLength(3);
    expect(parsed?.chunks[2]).toEqual({ o: 300, l: 300, h: "hash-0-2-abcdef123456" });
  });

  it("分块没有完整覆盖整包（中间有缺口）→ 拒绝", () => {
    const manifest = makeManifest([100, 200]);
    manifest.chunks[1].o = 150; // 与上一块重叠且末尾不齐
    expect(parseDeltaManifest(manifest)).toBeNull();
  });

  it("分块总长与 size 不符 → 拒绝", () => {
    const manifest = makeManifest([100, 200], 0, { size: 999 });
    expect(parseDeltaManifest(manifest)).toBeNull();
  });

  it("schema / algo / asset / 版本不符 → 拒绝", () => {
    expect(parseDeltaManifest(makeManifest([100], 0, { schema: 99 }))).toBeNull();
    expect(parseDeltaManifest(makeManifest([100], 0, { algo: "other" }))).toBeNull();
    expect(
      parseDeltaManifest(makeManifest([100]), { asset: "ZTV-v2.8.1-android-tv.apk" })
    ).toBeNull();
    expect(parseDeltaManifest(makeManifest([100]), { version: "2.9.0" })).toBeNull();
  });

  it("构建指纹不符（远端清单是旧构建的）→ 拒绝", () => {
    const manifest = makeManifest([100], 0, { buildId: "oldbuild" });
    expect(parseDeltaManifest(manifest, { buildId: "newbuild" })).toBeNull();
    expect(parseDeltaManifest(manifest, { buildId: "oldbuild" })).not.toBeNull();
  });

  it("宽严适度：声明体积与期望相差 1KB 以上才拒绝", () => {
    const manifest = makeManifest([1024]);
    expect(parseDeltaManifest(manifest, { size: 1024 })).not.toBeNull();
    expect(parseDeltaManifest(manifest, { size: 9999 })).toBeNull();
  });

  it("非对象 / 空分块 / 摘要过短 → 拒绝", () => {
    expect(parseDeltaManifest(null)).toBeNull();
    expect(parseDeltaManifest("{}")).toBeNull();
    expect(parseDeltaManifest(makeManifest([], 0, { size: 0 }))).toBeNull();
    const bad = makeManifest([100]);
    bad.chunks[0].h = "short";
    expect(parseDeltaManifest(bad)).toBeNull();
  });
});

describe("planDeltaUpdate（差异规划）", () => {
  it("未变分块复用本地基包，只标出变化分块", () => {
    const base = makeManifest([100, 100, 100, 100], 1);
    // 新包：块 0、2、3 内容不变；块 1 变化（新摘要）；块 2 偏移因块 1 变长而移动，但摘要匹配仍可复用
    const next: DeltaManifest = {
      schema: DELTA_SCHEMA,
      algo: DELTA_ALGO,
      asset: base.asset,
      version: base.version,
      buildId: "build456",
      size: 460,
      chunks: [
        { o: 0, l: 100, h: base.chunks[0].h },
        { o: 100, l: 160, h: "new-changed-chunk-hash-xyz" },
        { o: 260, l: 100, h: base.chunks[2].h },
        { o: 360, l: 100, h: base.chunks[3].h },
      ],
    };
    const plan = planDeltaUpdate(next, base);
    expect(plan.reusedChunks).toBe(3);
    expect(plan.reusedBytes).toBe(300);
    expect(plan.downloadChunks).toEqual([1]);
    expect(plan.downloadBytes).toBe(160);
    expect(plan.reuseFrom.get(0)).toBe(0);
    expect(plan.reuseFrom.get(2)).toBe(2);
    expect(plan.reuseFrom.get(3)).toBe(3);
    expect(plan.reuseFrom.has(1)).toBe(false);
  });

  it("没有基包时全部下载", () => {
    const next = makeManifest([100, 200]);
    const plan = planDeltaUpdate(next, null);
    expect(plan.reusedChunks).toBe(0);
    expect(plan.downloadChunks).toEqual([0, 1]);
    expect(plan.downloadBytes).toBe(300);
  });

  it("相同内容的分块可被多个新分块复用（同摘要共享同一基包块）", () => {
    const base = makeManifest([100, 100], 7);
    const next: DeltaManifest = {
      ...base,
      buildId: "b2",
      size: 300,
      chunks: [
        { o: 0, l: 100, h: base.chunks[0].h },
        { o: 100, l: 100, h: base.chunks[0].h },
        { o: 200, l: 100, h: base.chunks[1].h },
      ],
    };
    const plan = planDeltaUpdate(next, base);
    expect(plan.reusedBytes).toBe(300);
    expect(plan.downloadChunks).toEqual([]);
    expect(plan.reuseFrom.get(1)).toBe(0);
  });

  it("摘要相同但长度不同的分块不复用（避免按错误长度截取）", () => {
    const base = makeManifest([100], 3);
    const next: DeltaManifest = {
      ...base,
      buildId: "b2",
      chunks: [{ o: 0, l: 90, h: base.chunks[0].h }],
      size: 90,
    };
    const plan = planDeltaUpdate(next, base);
    expect(plan.reusedChunks).toBe(0);
    expect(plan.downloadChunks).toEqual([0]);
  });
});

describe("formatDeltaBytes", () => {
  it("按量级输出可读体积", () => {
    expect(formatDeltaBytes(0)).toBe("0 B");
    expect(formatDeltaBytes(512)).toBe("512 B");
    expect(formatDeltaBytes(2048)).toBe("2 KB");
    expect(formatDeltaBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatDeltaBytes(2 * 1024 * 1024 * 1024)).toBe("2.00 GB");
  });
});

describe("writeDeltaManifests 脚本端到端（CDC 分块可复用）", () => {
  it("同一安装包中间插入内容后，重新生成的清单仍能复用大部分旧分块", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ztv-delta-"));
    try {
      const dirA = path.join(tmpRoot, "a");
      const dirB = path.join(tmpRoot, "b");
      const outA = path.join(tmpRoot, "out-a");
      const outB = path.join(tmpRoot, "out-b");
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);
      const script = path.join(process.cwd(), "scripts", "writeDeltaManifests.js");
      const asset = "ZTV-v2.8.1-android.apk";

      // 约 3MB 的确定性伪随机内容，保证可以切出多个内容定义分块。
      // 注意必须用 Math.imul 做 32 位整数乘法：普通 * 在 2^53 以上会丢精度，
      // 生成的字节流会退化成低熵周期序列，导致 CDC 一个切点都切不出来。
      const size = 3 * 1024 * 1024;
      const original = Buffer.alloc(size);
      let state = 0x12345678;
      const nextByte = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
      };
      for (let i = 0; i < size; i += 1) {
        original[i] = nextByte() & 0xff;
      }
      fs.writeFileSync(path.join(dirA, asset), original);

      // 版本 B：在中间插入 8KB，并改写附近 512 字节，模拟 JS bundle 发生变化
      const insertAt = Math.floor(size / 2);
      const inserted = Buffer.alloc(8192, 0x5a);
      const modified = Buffer.concat([
        original.subarray(0, insertAt),
        inserted,
        original.subarray(insertAt),
      ]);
      for (let i = insertAt - 512; i < insertAt; i += 1) modified[i] = 0xa5;
      fs.writeFileSync(path.join(dirB, asset), modified);

      execFileSync(process.execPath, [script, dirA, outA], { cwd: process.cwd(), stdio: "pipe" });
      execFileSync(process.execPath, [script, dirB, outB], { cwd: process.cwd(), stdio: "pipe" });

      const manifestName = "ZTV-v2.8.1-android.delta.json";
      const rawA = JSON.parse(fs.readFileSync(path.join(outA, manifestName), "utf8"));
      const rawB = JSON.parse(fs.readFileSync(path.join(outB, manifestName), "utf8"));
      const parsedA = parseDeltaManifest(rawA, { asset, version: "2.8.1" });
      const parsedB = parseDeltaManifest(rawB, { asset, version: "2.8.1" });
      expect(parsedA).not.toBeNull();
      expect(parsedB).not.toBeNull();
      expect(parsedA!.size).toBe(size);
      expect(parsedB!.size).toBe(size + 8192);
      // 分块数量应是「多个」，而不是固定大小分块的边界
      expect(parsedA!.chunks.length).toBeGreaterThan(2);

      const plan = planDeltaUpdate(parsedB!, parsedA!);
      // 插入点之后的分块应重新对齐并复用，下载量显著小于整包
      expect(plan.reusedChunks).toBeGreaterThan(0);
      expect(plan.downloadBytes).toBeLessThan(parsedB!.size / 2);
      expect(plan.reusedBytes + plan.downloadBytes).toBe(parsedB!.size);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
