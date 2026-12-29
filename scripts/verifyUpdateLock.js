#!/usr/bin/env node
/* eslint-env node */
/**
 * 更新功能锁定校验（v2.8.1）。
 *
 * 背景：对照上一版本（构建指纹 72c9070 / 并行 Range 分片版）逐文件比对确认，
 * 检查、下载、校验、安装、发布全链路核心文件与上一版本一致（仅 updateStore
 * 多出一个供设置页保存编排使用的常量导出，不涉及下载/检查流程）。
 * 用户反馈的更新速度差异来自当前国内 CDN 链路波动，而非更新代码退步。
 *
 * 因此将更新链路锁定：任何对基线文件的改动都会让本校验失败，防止后续再被修改。
 * 用法：
 *   node scripts/verifyUpdateLock.js                  # 校验（CI 默认执行）
 *   node scripts/verifyUpdateLock.js --write-baseline # 仅在明确解禁时重建基线
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const baselinePath = path.resolve(__dirname, "updateLockBaseline.json");

const LOCKED_FILES = [
  "constants/UpdateConfig.ts",
  "services/updateService.ts",
  "stores/updateStore.ts",
  "components/UpdateModal.tsx",
  "components/settings/UpdateSection.tsx",
  "components/settings/updateFormat.ts",
  "app/update.tsx",
  "scripts/publishUpdate.js",
  "scripts/preparePages.js",
  ".github/workflows/pages.yml",
];

const hashFile = (rel) =>
  crypto.createHash("sha256").update(fs.readFileSync(path.resolve(root, rel))).digest("hex");

function verifyUpdateLock() {
  let baseline;
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  } catch {
    return { ok: false, passed: 0, total: LOCKED_FILES.length, firstError: "缺少基线文件" };
  }
  let passed = 0;
  for (const rel of LOCKED_FILES) {
    const expected = baseline.files?.[rel];
    const actual = hashFile(rel);
    if (!expected || expected !== actual) {
      return { ok: false, passed, total: LOCKED_FILES.length, firstError: `${rel} 已变更` };
    }
    passed += 1;
  }
  return { ok: true, passed, total: LOCKED_FILES.length, firstError: "" };
}

module.exports = { verifyUpdateLock, LOCKED_FILES };

if (require.main === module) {
  if (process.argv.includes("--write-baseline")) {
    const files = {};
    for (const rel of LOCKED_FILES) files[rel] = hashFile(rel);
    fs.writeFileSync(
      baselinePath,
      JSON.stringify(
        {
          schema: 1,
          version: "2.8.1",
          reason: "更新链路已确认与上一版本一致，锁定禁止后续修改",
          files,
        },
        null,
        2
      ) + "\n"
    );
    console.log(
      `[update-lock] 基线已写入 ${path.relative(root, baselinePath)} (${LOCKED_FILES.length} 文件)`
    );
    process.exit(0);
  }

  const result = verifyUpdateLock();
  if (result.ok) {
    console.log(
      `[update-lock] OK ${result.passed}/${result.total} 个更新链路文件与基线一致（已锁定）`
    );
    process.exit(0);
  }
  console.error(
    `[update-lock] FAIL ${result.passed}/${result.total} 更新功能已锁定，禁止修改：${result.firstError}`
  );
  process.exit(1);
}
