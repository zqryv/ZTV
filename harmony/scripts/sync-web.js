#!/usr/bin/env node
/**
 * 把 Expo Web 静态导出产物（web-build）转换成鸿蒙 App 可加载的离线包。
 *
 * 背景：鸿蒙 Web 组件通过 $rawfile('www/index.html') 加载本地资源，
 * 而 Expo Web 产物默认使用 /_expo/...、/assets/... 这类根绝对路径，
 * 在 rawfile 协议下会指向错误位置导致白屏。本脚本把绝对路径改写为相对路径，
 * 并生成深链路由入口、404 回退、version.json 等文件。
 *
 * 用法（在项目根目录或任意目录执行均可）：
 *   node harmony/scripts/sync-web.js [源导出目录]
 *
 * 源目录默认：web-build（项目根的 Expo Web 导出结果）。
 * 目标目录固定：<仓库>/harmony/entry/src/main/resources/rawfile/www
 */
const fs = require('fs');
const path = require('path');

const SCRIPT_DIR = __dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const srcDir = path.resolve(process.cwd(), process.argv[2] || 'web-build');
const dstDir = path.resolve(REPO_ROOT, 'harmony/entry/src/main/resources/rawfile/www');

if (!fs.existsSync(srcDir)) {
  console.error(`[sync-web] 源导出目录不存在: ${srcDir}`);
  console.error('[sync-web] 请先执行: npx expo export --platform web --output-dir web-build');
  process.exit(1);
}

/** 递归清空目标目录后复制，保证离线包与最新构建一致 */
fs.rmSync(dstDir, { recursive: true, force: true });
fs.mkdirSync(dstDir, { recursive: true });
fs.cpSync(srcDir, dstDir, { recursive: true });

/**
 * 把根绝对路径改写为相对路径，适配 rawfile 协议。
 * 幂等：重复的 ./ 不会叠加。
 */
const toRelative = (text) => {
  let out = text;
  // 资源与脚本引用："/_expo/..." -> "./_expo/..."
  out = out.replace(/(["'(])\/_expo\//g, '$1./_expo/');
  out = out.replace(/(["'(])\/assets\//g, '$1./assets/');
  // PWA 清单与图标
  out = out.replace(/href="\/manifest\.json"/g, 'href="./manifest.json"');
  out = out.replace(/href="\/icon\.svg"/g, 'href="./icon.svg"');
  // Pages 子路径 base（若源产物来自 preparePages.js）："/ZTV/..." -> "./..."
  out = out.replace(/(["'(])\/ZTV\//g, '$1./');
  return out;
};

/** 遍历目录下所有 html/js/json 文本文件并改写路径 */
const TEXT_EXT = new Set(['.html', '.js', '.json', '.css']);
let patched = 0;
const walk = (folder) => {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (TEXT_EXT.has(path.extname(entry.name))) {
      const before = fs.readFileSync(full, 'utf8');
      const after = toRelative(before);
      if (after !== before) {
        fs.writeFileSync(full, after, 'utf8');
        patched++;
      }
    }
  }
};
walk(dstDir);

/** 生成 404 回退（与首页一致），便于 WebView 深链刷新 */
const indexPath = path.join(dstDir, 'index.html');
if (fs.existsSync(indexPath)) {
  const html = fs.readFileSync(indexPath, 'utf8');
  fs.writeFileSync(path.join(dstDir, '404.html'), html, 'utf8');
}

/** 深链路由入口：让 /search、/music 等在浏览器/调试中直接可见 */
const ROUTES = ['search', 'music', 'radio', 'live', 'play', 'detail', 'favorites', 'settings'];
if (fs.existsSync(indexPath)) {
  const html = fs.readFileSync(indexPath, 'utf8');
  for (const route of ROUTES) {
    const routeDir = path.join(dstDir, route);
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(path.join(routeDir, 'index.html'), html, 'utf8');
  }
}

/** 发布精简版本文件，供 App 内「检查更新」与调试读取 */
const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(dstDir, 'version.json'),
  JSON.stringify({ version: pkg.version, appVersion: pkg.version, updatedAt: new Date().toISOString() }, null, 2) + '\n',
  'utf8',
);

/** PWA manifest 改为相对路径，保证 rawfile 下安装/图标可用 */
const manifestPath = path.join(dstDir, 'manifest.json');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  manifest = manifest
    .replace(/"start_url"\s*:\s*"\/"/g, '"start_url": "./"')
    .replace(/"scope"\s*:\s*"\/"/g, '"scope": "./"')
    .replace(/"src"\s*:\s*"\/icon\.svg"/g, '"src": "./icon.svg"');
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

const assetCount = fs.existsSync(path.join(dstDir, '_expo'))
  ? fs.readdirSync(path.join(dstDir, '_expo'), { recursive: true }).length
  : 0;
console.log(`[sync-web] src=${srcDir}`);
console.log(`[sync-web] dst=${dstDir}`);
console.log(`[sync-web] 改写路径文件 ${patched} 个，_expo 资源 ${assetCount} 项`);
console.log('[sync-web] 完成：可用 DevEco Studio 构建 HAP');
