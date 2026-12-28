#!/usr/bin/env node
/**
 * 把 Expo Web 静态导出产物整理成 GitHub Pages 项目站点（/ZTV/）可用目录。
 *
 * 用法：node scripts/preparePages.js <output-dir> [base]
 *  - 修正资源绝对路径为带 base 的形式（兼容未设置 EXPO_BASE_URL 的导出）；
 *  - 生成 404.html 作为 SPA 深链回退、.nojekyll 保留下划线资源目录；
 *  - 修正 PWA manifest 为相对路径，保证子路径安装可用。
 */
const fs = require("fs");
const path = require("path");

const dir = process.argv[2] || "web-build";
// Git Bash / MSYS 会把以 / 开头的参数转换成本机盘符路径，这里做规范化回退
const rawBase = process.argv[3] || "/ZTV";
const base = /^\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(rawBase)
  ? rawBase.replace(/\/$/, "")
  : "/ZTV";
const root = path.resolve(process.cwd(), dir);

if (!fs.existsSync(root)) {
  console.error(`[preparePages] 导出目录不存在: ${root}`);
  process.exit(1);
}

const readFile = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const writeFile = (rel, content) => fs.writeFileSync(path.join(root, rel), content, "utf8");

/** 清理 Git Bash / MSYS 把 /ZTV 自动改写成本机盘符路径造成的污染 */
const cleanBadBase = (text) =>
  text.replace(/[A-Za-z]:\/[^"'\s)]*?\/ZTV\//g, `${base}/`);

/** 把根路径资源引用改写到项目站点子路径；正则本身幂等，可重复执行 */
const rewritePaths = (text) => {
  let out = cleanBadBase(text);
  out = out.replace(/(["'(])\/_expo\//g, `$1${base}/_expo/`);
  out = out.replace(/(["'(])\/assets\//g, `$1${base}/assets/`);
  out = out.replace(/href="\/manifest\.json"/g, `href="${base}/manifest.json"`);
  out = out.replace(/href="\/icon\.svg"/g, `href="${base}/icon.svg"`);
  return out;
};

let html = readFile("index.html");
html = rewritePaths(html);
if (!html.includes("viewport-fit=cover")) {
  html = html.replace("width=device-width, initial-scale=1", "width=device-width, initial-scale=1, viewport-fit=cover");
}
html = html.replace('<html lang="en">', '<html lang="zh-CN">');
if (!html.includes('name="theme-color"')) {
  html = html.replace("</head>", '  <meta name="theme-color" content="#0B0E13" />\n  </head>');
}
if (!html.includes('name="description"')) {
  html = html.replace("</head>", '  <meta name="description" content="ZTV 全端视频直播、在线音乐与网络收音机，适配电视与投影仪大屏" />\n  </head>');
}
writeFile("index.html", html);
writeFile("404.html", html);
writeFile(".nojekyll", "");

// 显式路由入口：让 /ZTV/search 等深链直接返回 200，而不是靠 404.html 兜底
const ROUTES = ["search", "music", "radio", "live", "play", "detail", "favorites", "settings", "update"];
for (const route of ROUTES) {
  const routeDir = path.join(root, route);
  fs.mkdirSync(routeDir, { recursive: true });
  fs.writeFileSync(path.join(routeDir, "index.html"), html, "utf8");
}

// 精简版本文件：作为 Pages 兜底版本检查端点。
// publishUpdate.js 已写出带 buildId 的 version.json 时必须保留，避免备用清单与 update.json 不同源。
const projectRoot = process.cwd();
const versionPath = path.join(root, "version.json");
if (!fs.existsSync(versionPath)) {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
  writeFile("version.json", JSON.stringify({
    version: pkg.version,
    appVersion: pkg.version,
    updatedAt: new Date().toISOString(),
  }, null, 2) + "\n");
  console.log("[preparePages] version.json 已生成（publishUpdate 未产出）");
} else {
  console.log("[preparePages] version.json 保留 publishUpdate.js 产出的同源清单");
}

// 早期版本：把构建指纹发布到站点。
// 版本号不再递增，客户端靠 build-info.json 的 buildId 判断「远端是否换了新构建」，
// 因此这是「版本号不变也能感知更新」的核心端点，必须与站点同批发布。
const buildInfoSrc = path.join(projectRoot, "build-info.json");
if (fs.existsSync(buildInfoSrc)) {
  fs.copyFileSync(buildInfoSrc, path.join(root, "build-info.json"));
  console.log("[preparePages] build-info.json 已发布到站点");
} else {
  console.warn("[preparePages] 警告：根目录缺少 build-info.json，客户端将退回只比版本号");
}

// v2.8.1 国内优先重建：统一更新清单由 publishUpdate.js 写入站点根目录，
// 这里只做存在性检查与日志提示，缺失时客户端会自动回退到 GitHub API。
if (fs.existsSync(path.join(root, "update.json"))) {
  console.log("[preparePages] update.json 已发布到站点");
} else {
  console.warn("[preparePages] 提示：站点缺少 update.json，客户端将回退到 GitHub API");
}
const downloadsDir = path.join(root, "downloads");
if (fs.existsSync(downloadsDir)) {
  const hosted = fs.readdirSync(downloadsDir).filter((name) => /\.(apk|zip|exe|dmg|deb|ipa)$/i.test(name));
  console.log(`[preparePages] downloads/ 托管安装包 ${hosted.length} 个: ${hosted.join(", ")}`);
}

// PWA manifest：子路径安装时 start_url / scope / icons 必须是相对或带 base 的路径
const manifestPath = "manifest.json";
if (fs.existsSync(path.join(root, manifestPath))) {
  let manifest = readFile(manifestPath);
  manifest = manifest
    .replace(/"start_url"\s*:\s*"\/"/g, '"start_url": "./"')
    .replace(/"scope"\s*:\s*"\/"/g, '"scope": "./"')
    .replace(/"src"\s*:\s*"\/icon\.svg"/g, '"src": "./icon.svg"');
  writeFile(manifestPath, manifest);
}

// bundle 内的绝对路径资源（字体 / 图片等）同样需要带 base
const jsDir = path.join(root, "_expo", "static", "js");
if (fs.existsSync(jsDir)) {
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".js")) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        const patched = rewritePaths(readFile(rel));
        if (patched !== readFile(rel)) writeFile(rel, patched);
      }
    }
  };
  walk(jsDir);
}

const assetCount = fs.existsSync(path.join(root, "_expo"))
  ? fs.readdirSync(path.join(root, "_expo"), { recursive: true }).length
  : 0;
console.log(`[preparePages] base=${base} dir=${root}`);
console.log(`[preparePages] index.html + 404.html + .nojekyll 已生成，_expo 资源 ${assetCount} 项`);
