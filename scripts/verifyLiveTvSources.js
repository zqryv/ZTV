#!/usr/bin/env node
/**
 * 电视源校验脚本（当前版本 2.8.1 · CK-TV 移植绑定源移除后）。
 *
 * 电视入口不再预置频道快照：频道完全来自用户自行添加的 M3U 直播源
 * （行为对齐 OrionTV 最新版「直播源地址」配置）。本脚本校验：
 *   1) M3U 组装/解析、候选线路、央视动态取流等通用能力；
 *   2) 默认配置无预置源、历史废弃源过滤、用户源保留。
 *
 * 离线结构校验（默认，发版前必跑）：
 *   node scripts/verifyLiveTvSources.js
 * 在线实测（公共清单抽样 + HLS 探活 + 央视官方接口动态取流）：
 *   node scripts/verifyLiveTvSources.js --online
 */
/* eslint-env node */
const ts = require("typescript");
const Module = require("module");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const ONLINE = process.argv.includes("--online");

const tsCache = new Map();
function loadTs(rel) {
  const abs = path.resolve(root, rel);
  if (tsCache.has(abs)) return tsCache.get(abs).exports;
  const src = fs.readFileSync(abs, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = new Module(abs, module);
  mod.filename = abs;
  mod.paths = Module._nodeModulePaths(path.dirname(abs));
  tsCache.set(abs, mod);
  const originalRequire = mod.require.bind(mod);
  mod.require = (id) => {
    if (id.startsWith("@/")) {
      const sub = id.slice(2);
      return loadTs(sub.endsWith(".ts") ? sub : `${sub}.ts`);
    }
    if (id.startsWith("./") || id.startsWith("../")) {
      const target = path.resolve(path.dirname(abs), id);
      const r = path.relative(root, target).replace(/\\/g, "/");
      if (fs.existsSync(`${target}.ts`)) return loadTs(`${r}.ts`);
      if (fs.existsSync(path.join(target, "index.ts"))) return loadTs(`${r}/index.ts`);
    }
    return originalRequire(id);
  };
  mod._compile(out, abs);
  return mod.exports;
}

const results = [];
function check(name, ok, detail = "") {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " | " + detail : ""}`);
}

async function fetchText(url, timeoutMs = 10000, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        Accept: "*/*",
        ...headers,
      },
    });
    if (!resp.ok) return { ok: false, status: resp.status, text: "" };
    return { ok: true, status: resp.status, text: await resp.text() };
  } catch (err) {
    return { ok: false, status: 0, text: "", error: String(err && err.message) };
  } finally {
    clearTimeout(timer);
  }
}

function resolveUrl(base, ref) {
  try {
    return new URL(ref, base).toString();
  } catch {
    return "";
  }
}

/** 实测一条 HLS：主清单 -> 中间码率子清单（兼容 4K 主源） -> 分片可读 */
async function probeHls(url, timeoutMs = 10000) {
  const m = await fetchText(url, timeoutMs);
  if (!m.ok || !m.text.slice(0, 512).includes("#EXTM3U")) return { ok: false, reason: `playlist-${m.status}` };
  const lines = m.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const variantUrls = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("#EXT-X-STREAM-INF") && lines[i + 1]) {
      variantUrls.push(resolveUrl(url, lines[i + 1]));
    }
  }
  const tryVariants = variantUrls.length
    ? Array.from(new Set([variantUrls[0], variantUrls[Math.min(1, variantUrls.length - 1)]]))
    : [url];
  let lastReason = "no-variant";
  for (const vu of tryVariants) {
    const v = await fetchText(vu, timeoutMs);
    if (!v.ok || !v.text.slice(0, 512).includes("#EXTM3U")) {
      lastReason = `variant-${v.status}`;
      continue;
    }
    const segs = v.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((s) => resolveUrl(vu, s))
      .filter(Boolean);
    if (!segs.length) {
      lastReason = "no-segment";
      continue;
    }
    const samples = Array.from(new Set([segs[segs.length - 1], segs[0]]));
    for (const sample of samples) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(sample, {
          signal: controller.signal,
          headers: { "User-Agent": "Mozilla/5.0", Accept: "*/*" },
        });
        if (!resp.ok) {
          lastReason = `segment-${resp.status}`;
          continue;
        }
        // 只读取首块（>=188 字节）即可验证真实分片流与 TS 同步字节，避免并发拉整片挤占带宽
        const reader = resp.body.getReader();
        let buf = new Uint8Array(0);
        while (buf.byteLength < 188) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const merged = new Uint8Array(buf.byteLength + value.byteLength);
          merged.set(buf, 0);
          merged.set(value, buf.byteLength);
          buf = merged;
        }
        try { await reader.cancel(); } catch (_) {}
        if (buf.byteLength < 188) {
          lastReason = "segment-short";
          continue;
        }
        return { ok: true, ts: buf[0] === 0x47, bytes: buf.byteLength };
      } catch {
        lastReason = "segment-network";
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return { ok: false, reason: lastReason };
}

async function poolMap(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 示例频道（模拟用户自定义 M3U 源；CK-TV 移植绑定源已移除，不再有内置频道快照） */
const SAMPLE_CHANNELS = [
  { tvgId: "cctv1", name: "CCTV-1 综合", group: "央视", url: "https://example.com/cctv1.m3u8" },
  { tvgId: "hunan", name: "湖南卫视", group: "卫视", url: "https://example.com/hn.m3u8", urls: ["https://example.com/hn.m3u8", "https://example.com/hn-bak.m3u8"] },
  { tvgId: "gtv", name: "广东卫视", group: "卫视", url: "https://example.com/gd.m3u8" },
];

(async () => {
  const liveSources = loadTs("constants/LiveSources.ts");
  const liveTv = loadTs("services/liveTv.ts");
  const m3u = loadTs("services/m3u.ts");

  const m3uText = liveTv.buildLiveTvM3u(SAMPLE_CHANNELS);
  const parsed = m3u.parseM3U(m3uText);
  check("buildLiveTvM3u 输出可被 parseM3U 无损解析（名称/分组/ID 一致）",
    parsed.length === SAMPLE_CHANNELS.length &&
    parsed.every((ch, i) => ch.id === SAMPLE_CHANNELS[i].tvgId && ch.group === SAMPLE_CHANNELS[i].group),
    `${parsed.length}/${SAMPLE_CHANNELS.length}`);

  const candidates = liveTv.getStaticStreamCandidates(SAMPLE_CHANNELS[1]);
  check("候选线路去重且把当前频道地址放在首位",
    candidates[0] === SAMPLE_CHANNELS[1].url &&
    new Set(candidates).size === candidates.length &&
    candidates.length >= 2,
    candidates.join(" | "));

  const defCfg = liveSources.normalizeLiveSourcesConfig(null);
  check("默认配置不预置任何源，电视/K歌入口均未绑定（CK-TV 绑定源已移除）",
    defCfg.sources.length === 0 &&
    defCfg.bindings.tv === null &&
    defCfg.bindings.mtv === null);

  const legacyCfg = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [
      { id: "builtin-tv-cn", name: "旧源", url: "https://example.com/x.m3u", createdAt: 1 },
      { id: "preset-tv-cktv", name: "CK-TV 移植源", url: "builtin://tv-cktv", createdAt: 2 },
    ],
    bindings: { tv: "preset-tv-cktv", mtv: null },
  });
  check("历史废弃源与 CK-TV 移植绑定源 id 均被过滤，绑定自动失效",
    !legacyCfg.sources.some((s) => s.id === "builtin-tv-cn" || s.id === "preset-tv-cktv") &&
    legacyCfg.bindings.tv === null);

  const userSrc = { id: "u1", name: "我的源", url: "https://example.com/my.m3u", createdAt: 1 };
  const userCfg = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [userSrc],
    bindings: { tv: "u1", mtv: null },
  });
  check("用户自定义源保留且可绑定电视入口",
    userCfg.sources.length === 1 && userCfg.sources[0].id === "u1" && userCfg.bindings.tv === "u1");

  const sampleCntv = `var html5VideoData = '{"hls_url":{"hls1":"https://wstvcpudtxy.liveplay.myqcloud.com/a/index.m3u8?contentid=1","hls3":"wstv?group&drm=1","hls5":"https://pic.v.myalicdn.com/pic/a.png","hls6":"https://pic.v.myalicdn.com/audio/a.m3u8"}}';`;
  const cntvParsed = liveTv.extractCntvHlsUrls(sampleCntv);
  check("央视接口解析过滤图片伪流、音频流与非 m3u8 占位，仅保留可信 https HLS",
    cntvParsed.length === 1 && cntvParsed[0].includes(".m3u8"));

  check("CK-TV 移植频道快照文件已移除，电视源改由用户 M3U 提供",
    !fs.existsSync(path.resolve(root, "constants/LiveChannelSources.ts")) &&
    typeof liveTv.buildLiveTvM3u === "function" &&
    typeof liveTv.getStaticStreamCandidates === "function");

  if (ONLINE) {
    console.log("\n-- 在线实测：用户 M3U 链路（公共清单抽样拉取 + HLS 探活 + 央视动态取流） --");
    // 用国内可达的镜像拉一份公共中国频道清单，模拟「用户添加 M3U 源」的真实链路
    const CANDIDATE_LISTS = [
      "https://fastly.jsdelivr.net/gh/iptv-org/iptv@master/streams/cn.m3u",
      "https://testingcf.jsdelivr.net/gh/iptv-org/iptv@master/streams/cn.m3u",
      "https://cdn.jsdelivr.net/gh/iptv-org/iptv@master/streams/cn.m3u",
    ];
    let userChannels = [];
    for (const listUrl of CANDIDATE_LISTS) {
      const r = await fetchText(listUrl, 12000);
      if (r.ok && r.text.includes("#EXTM3U")) {
        userChannels = m3u.parseM3U(r.text);
        if (userChannels.length > 0) break;
      }
    }
    check("在线实测：用户 M3U 清单可拉取并解析出频道", userChannels.length >= 20, `共 ${userChannels.length} 个频道`);

    const sample = userChannels.slice(0, 12);
    const perChannel = await poolMap(sample, 6, async (ch) => {
      const r = await probeHls(ch.url, 10000);
      return { ch, staticOk: r.ok ? { url: ch.url, ts: r.ts } : null, lastReason: r.ok ? "" : r.reason };
    });
    const staticOkCount = perChannel.filter((r) => r.staticOk).length;
    check("在线实测：抽样频道至少半数静态可播（主清单/子清单/分片全链路）",
      sample.length === 0 || staticOkCount >= Math.ceil(sample.length / 2),
      `静态可播 ${staticOkCount}/${sample.length}`);

    const failed = perChannel.filter((r) => !r.staticOk);
    for (const f of failed) {
      console.log(`FAIL-DETAIL ${f.ch.name} | ${f.ch.url} | ${f.lastReason}`);
    }

    // 央视 pa:// 动态取流通道仍然可用（与用户源无关的通用能力）
    const dyn = await liveTv.fetchCntvLiveUrls("pa://cctv_p2p_hdcctv1", 6000);
    check("在线实测：央视官方动态接口可返回可信 HLS 地址", dyn.length > 0, dyn[0] || "empty");
  }

  const passed = results.filter(Boolean).length;
  console.log(`\nRESULT ${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
