#!/usr/bin/env node
/**
 * 电视源与来源溯源校验脚本（当前版本 2.8.1）。
 *
 * 离线结构校验（默认，发版前必跑）：
 *   node scripts/verifyLiveTvSources.js
 * 在线实测（逐个拉取 m3u8、子清单与分片，并测试央视官方接口动态取流）：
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

(async () => {
  const sources = loadTs("constants/LiveChannelSources.ts");
  const liveSources = loadTs("constants/LiveSources.ts");
  const liveTv = loadTs("services/liveTv.ts");
  const m3u = loadTs("services/m3u.ts");

  const channels = sources.LIVE_TV_CHANNELS;
  check("内置频道数量充足（>=50）", channels.length >= 50, `共 ${channels.length} 个频道`);

  const ids = new Set(channels.map((c) => c.tvgId));
  check("频道 tvgId 唯一且非空", ids.size === channels.length && !ids.has(""));
  check("每个频道首选与备用地址均为合法 http(s) HLS 且 urls 非空",
    channels.every(
      (c) =>
        typeof c.url === "string" &&
        /^https?:\/\//.test(c.url) &&
        Array.isArray(c.urls) &&
        c.urls.length >= 1 &&
        c.urls[0] === c.url &&
        c.urls.every((u) => /^https?:\/\//.test(u)) &&
        new Set(c.urls).size === c.urls.length
    ));

  check("每个频道溯源链完整（原始出处 / ck_tv 固定 commit 文件链接 / 最上游清单）",
    channels.every(
      (c) =>
        c.origin &&
        /^https?:\/\//.test(c.originUrl) &&
        c.aggregator &&
        c.upstreamCommit &&
        c.upstreamCommit.length === 40 &&
        c.upstreamFileUrl.includes(c.upstreamCommit) &&
        c.upstreamFileUrl.includes("github.com/1837620622/ck_tv") &&
        c.upstreamListUrl &&
        c.verifiedAt === sources.CKTV_UPSTREAM.verifiedAt
    ));

  const coded = channels.filter((c) => c.code);
  check("带 pa:// 动态取流码的频道全部格式合法且归属卫视",
    coded.length >= 20 &&
    coded.every((c) => liveTv.isValidCntvCode(c.code) && c.group === "卫视"),
    `${coded.length} 个动态频道`);

  const m3uText = liveTv.buildLiveTvM3u();
  const parsed = m3u.parseM3U(m3uText);
  check("本地快照生成的 M3U 可被 parseM3U 完整解析且分组/ID 一致",
    parsed.length === channels.length &&
    parsed.every((ch, i) => ch.id === channels[i].tvgId && ch.group === channels[i].group),
    `${parsed.length}/${channels.length}`);

  const parsedBuiltin = await m3u.fetchAndParseM3u(liveTv.BUILTIN_TV_M3U_URL);
  const testBuiltin = await m3u.testM3uUrl(liveTv.BUILTIN_TV_M3U_URL);
  check("fetchAndParseM3u / testM3uUrl 支持 builtin:// 本地源（无需网络）",
    parsedBuiltin.length === channels.length && testBuiltin.ok && testBuiltin.channelCount === channels.length);

  const defCfg = liveSources.normalizeLiveSourcesConfig(null);
  check("默认配置绑定内置精选源到电视入口",
    defCfg.sources.length === 1 && defCfg.bindings.tv === liveSources.BUILTIN_TV_SOURCE_ID);

  const legacyCfg = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [{ id: "builtin-tv-cn", name: "旧源", url: "https://example.com/x.m3u", createdAt: 1 }],
    bindings: { tv: "builtin-tv-cn", mtv: null },
  });
  check("历史废弃内置源被过滤且新版内置源自动补位",
    !legacyCfg.sources.some((s) => s.id === "builtin-tv-cn") &&
    legacyCfg.bindings.tv === liveSources.BUILTIN_TV_SOURCE_ID);

  const userSrc = { id: "u1", name: "我的源", url: "https://example.com/my.m3u", createdAt: 1 };
  const userCfg = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [userSrc],
    bindings: { tv: "u1", mtv: null },
  });
  check("用户自定义源保留且可绑定电视入口，内置源共存",
    userCfg.sources.length === 2 && userCfg.bindings.tv === "u1");

  const disabledCfg = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [],
    bindings: { tv: null, mtv: null },
    disabledBuiltinIds: [liveSources.BUILTIN_TV_SOURCE_ID],
  });
  check("用户删除内置源后记录 disabledBuiltinIds 且重启不复活",
    disabledCfg.sources.length === 0 && disabledCfg.bindings.tv === null);

  const sampleCntv = `var html5VideoData = '{"hls_url":{"hls1":"https://wstvcpudtxy.liveplay.myqcloud.com/a/index.m3u8?contentid=1","hls3":"wstv?group&drm=1","hls5":"https://pic.v.myalicdn.com/pic/a.png","hls6":"https://pic.v.myalicdn.com/audio/a.m3u8"}}';`;
  const cntvParsed = liveTv.extractCntvHlsUrls(sampleCntv);
  check("央视接口解析过滤图片伪流、音频流与非 m3u8 占位，仅保留可信 https HLS",
    cntvParsed.length === 1 && cntvParsed[0].includes(".m3u8"));

  check("已登记的 ck_tv 剔除源清单包含具体失败原因（便于日后复查替换）",
    Array.isArray(sources.CKTV_REJECTED_SOURCES) &&
    sources.CKTV_REJECTED_SOURCES.length >= 10 &&
    sources.CKTV_REJECTED_SOURCES.every((r) => r.name && r.reason && r.upstreamFile));

  if (ONLINE) {
    console.log("\n-- 开始在线实测全部内置频道的静态线路与动态取流 --");
    // 每个频道并发测它自己的候选 urls（每频道最多测前 2 条即可证明静态可用，全部 urls 也汇总统计）
    const perChannel = await poolMap(channels, 8, async (ch) => {
      let staticOk = null;
      let lastReason = "";
      for (const u of ch.urls) {
        const r = await probeHls(u, 10000);
        if (r.ok) { staticOk = { url: u, ts: r.ts }; break; }
        lastReason = r.reason;
      }
      let dynCount = 0;
      if (ch.code) {
        const dyn = await liveTv.fetchCntvLiveUrls(ch.code, 6000);
        dynCount = dyn.length;
      }
      return { ch, staticOk, dynCount, lastReason };
    });
    const staticOkCount = perChannel.filter((r) => r.staticOk).length;
    const dynCodes = perChannel.filter((r) => r.ch.code);
    const dynOkCount = dynCodes.filter((r) => r.dynCount > 0).length;
    check("在线实测：每个频道至少有一条可用播放来源（静态可播或动态接口可取流）",
      perChannel.every((r) => r.staticOk || r.dynCount > 0),
      `静态可播 ${staticOkCount}/${channels.length}，官方动态接口可取流 ${dynOkCount}/${dynCodes.length}`);

    const rescued = perChannel.filter((r) => !r.staticOk && r.dynCount > 0).map((r) => r.ch.name);
    if (rescued.length) {
      console.log(`INFO 静态地址本轮不可达但已由官方动态接口兜底的频道：${rescued.join("、")}`);
    }
    const failed = perChannel.filter((r) => !r.staticOk && r.dynCount === 0);
    for (const f of failed) {
      console.log(`FAIL-DETAIL ${f.ch.name} | ${f.ch.url} | ${f.lastReason}`);
    }
  }

  const passed = results.filter(Boolean).length;
  console.log(`\nRESULT ${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
