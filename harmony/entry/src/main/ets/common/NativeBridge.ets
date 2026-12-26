/**
 * ZTV 鸿蒙原生能力桥（ArkTS）。
 *
 * ## 为什么需要这一层
 *
 * v2.8.0 及更早的鸿蒙包是「WebView 套壳」：全部界面由 Expo Web 产物渲染，
 * 鸿蒙工程只负责开一个 Web 组件。这带来三个**功能缺失**，是 Web 模式
 * 无法弥补的（不是体验问题，是根本做不到）：
 *
 *  1. **播放器**：Web 端 HLS 依赖 MSE，鸿蒙 Web 组件不提供，
 *     导致 m3u8 直播与点播播不了。
 *  2. **离线缓存**：`expo-file-system` 在鸿蒙 Web 容器里没有实现。
 *  3. **应用更新**：更新包下载依赖原生实现，Web 模式下拿不到。
 *
 * 本版把下载、缓存、打开文件下沉到 ArkTS 原生层，用系统 Kit 实现，
 * Web 层只做展示与交互。
 *
 * ## 设计约束
 *
 * - 只用 HarmonyOS SDK 稳定 Kit（API 12），不引入第三方包；
 * - 每项能力都做**降级**：失败返回明确错误码 + 中文说明，
 *   由 UI 提示用户，而不是静默失败或卡死；
 * - 统一用 `ArrayBuffer` 传递字节，避免 ArkTS 严格模式下
 *   `Uint8Array.buffer` 的类型摩擦。
 */

import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x5a54;
const TAG = 'ZTVNative';

/** 原生能力的统一返回结构：成功带数据，失败带可读原因 */
export interface NativeResult {
  ok: boolean;
  data?: string;
  /** 失败时的机器可读错误码，UI 据此决定提示文案 */
  errorCode?: string;
  /** 面向用户的中文说明 */
  message?: string;
}

/** 下载进度回调 */
export type DownloadProgress = (received: number, total: number) => void;

/**
 * 下载一个文件到应用沙箱并返回本地路径。
 *
 * 与 Web 侧 `updateDownloader` 的 Range 分块策略一致：先探测体积，
 * 再按块续传，弱网下不会整包重来。
 */
export class NativeDownloader {
  /** 单块大小：512KB（与 Web 侧一致，过大会在弱网下超时） */
  private static readonly CHUNK_SIZE: number = 512 * 1024;

  /**
   * 探测远端文件体积。失败返回 0，调用方据此退回「一次性下载」。
   *
   * 读 `Content-Range` 而不是 `Content-Length`：探测请求只要 1 字节，
   * `Content-Length` 恒为 1，拿不到真实总长（这是 Web 侧踩过的坑）。
   */
  static async probeSize(url: string, timeoutMs: number = 8000): Promise<number> {
    const req = http.createHttp();
    try {
      const res = await req.request(url, {
        method: http.RequestMethod.GET,
        header: { Range: 'bytes=0-0' },
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        expectDataType: http.HttpDataType.STRING,
      });
      if (res.responseCode !== 206 && res.responseCode !== 200) {
        return 0;
      }
      const header = res.header as Record<string, string>;
      const contentRange = String(header['content-range'] ?? header['Content-Range'] ?? '');
      const total = Number.parseInt(contentRange.split('/').pop() ?? '', 10);
      if (Number.isFinite(total) && total > 0) {
        return total;
      }
      const len = Number.parseInt(String(header['content-length'] ?? '0'), 10);
      return Number.isFinite(len) && len > 0 && res.responseCode === 200 ? len : 0;
    } catch (err) {
      const e = err as BusinessError;
      hilog.warn(DOMAIN, TAG, 'probeSize failed: %{public}d %{public}s', e.code, e.message);
      return 0;
    } finally {
      req.destroy();
    }
  }

  /**
   * 分块下载到目标路径，支持断点续传。
   *
   * @param url 远端地址
   * @param target 沙箱内目标文件绝对路径
   * @param onProgress 进度回调（received / total 字节）
   */
  static async download(
    url: string,
    target: string,
    onProgress?: DownloadProgress,
  ): Promise<NativeResult> {
    const total = await this.probeSize(url);
    if (total <= 0) {
      // 体积未知：单次请求整包下载（大文件风险较高，但好过完全不可用）
      return this.downloadWhole(url, target, onProgress);
    }

    const chunkCount = Math.ceil(total / this.CHUNK_SIZE);
    let received = 0;
    try {
      // 已存在的部分文件说明此前中断过：按已下载字节数续传
      let start = 0;
      if (fs.accessSync(target)) {
        start = fs.statSync(target).size;
        if (start >= total) {
          return { ok: true, data: target };
        }
        received = start;
      }

      const file = fs.openSync(target, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE);
      try {
        for (let index = Math.floor(start / this.CHUNK_SIZE); index < chunkCount; index++) {
          const from = index * this.CHUNK_SIZE;
          const to = Math.min(from + this.CHUNK_SIZE - 1, total - 1);
          // v2.8.1 第十七轮：单块失败（弱网超时 / 镜像返回空）不再立刻中断整次下载，
          // 每块最多重试 3 次（退避 300/600ms），已写入的分块全部保留，下次可从断点续传
          let bytes = new ArrayBuffer(0);
          let lastError = '';
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              bytes = await this.fetchRange(url, from, to);
              if (bytes.byteLength > 0) {
                lastError = '';
                break;
              }
              lastError = '返回空数据';
            } catch (err) {
              const e = err as BusinessError;
              lastError = e.message ?? '请求失败';
            }
            if (attempt < 3) {
              await new Promise<void>((resolve) => {
                setTimeout(() => resolve(), attempt * 300);
              });
            }
          }
          if (bytes.byteLength === 0) {
            return {
              ok: false,
              errorCode: 'EMPTY_CHUNK',
              message: `第 ${index + 1}/${chunkCount} 块连续 3 次失败（${lastError}），已下载部分保留可续传`,
            };
          }
          // 续传时首块可能只写剩余部分；写入偏移必须是「绝对文件偏移」from + skip。
          // 旧实现写成 offset: skip，非续传首块（skip=0）会把数据写到文件开头导致整包损坏。
          const skip = Math.max(0, start - from);
          const absolute = from + skip;
          if (bytes.byteLength > skip) {
            const payload = skip > 0 ? bytes.slice(skip) : bytes;
            fs.writeSync(file.fd, payload, { offset: absolute });
            received += payload.byteLength;
            onProgress?.(received, total);
          }
        }
      } finally {
        fs.closeSync(file);
      }

      const finalSize = fs.statSync(target).size;
      if (finalSize !== total) {
        return {
          ok: false,
          errorCode: 'SIZE_MISMATCH',
          message: `下载不完整：${finalSize}/${total} 字节，可重试续传`,
        };
      }
      return { ok: true, data: target };
    } catch (err) {
      const e = err as BusinessError;
      hilog.error(DOMAIN, TAG, 'download failed: %{public}d %{public}s', e.code, e.message);
      return { ok: false, errorCode: 'DOWNLOAD_FAILED', message: e.message ?? '下载失败' };
    }
  }

  /** 取单个 Range 分块，返回原始字节 */
  private static async fetchRange(url: string, from: number, to: number): Promise<ArrayBuffer> {
    const req = http.createHttp();
    try {
      const res = await req.request(url, {
        method: http.RequestMethod.GET,
        header: { Range: `bytes=${from}-${to}` },
        // 分块超时按体积换算：512KB 在 12KB/s 的弱网镜像上需要 ~43s；
        // 读超时 60s 与 Web 侧 CHUNK_TIMEOUT_MAX_MS 上限接近，配合外层 3 次重试
        connectTimeout: 12000,
        readTimeout: 60000,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
      });
      if (res.responseCode !== 206 && res.responseCode !== 200) {
        return new ArrayBuffer(0);
      }
      return res.result as ArrayBuffer;
    } finally {
      req.destroy();
    }
  }

  /** 整包下载兜底（体积未知时使用）：弱网下整包单请求容易超时，允许重试 1 次 */
  private static async downloadWhole(
    url: string,
    target: string,
    onProgress?: DownloadProgress,
  ): Promise<NativeResult> {
    let lastCode = 0;
    let lastMessage = '下载失败';
    for (let attempt = 1; attempt <= 2; attempt++) {
      const req = http.createHttp();
      try {
        const res = await req.request(url, {
          method: http.RequestMethod.GET,
          connectTimeout: 12000,
          readTimeout: 5 * 60 * 1000,
          expectDataType: http.HttpDataType.ARRAY_BUFFER,
        });
        if (res.responseCode !== 200) {
          lastCode = res.responseCode;
          lastMessage = '服务器返回异常，请稍后重试';
          continue;
        }
        const buf = res.result as ArrayBuffer;
        const file = fs.openSync(
          target,
          fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC,
        );
        try {
          fs.writeSync(file.fd, buf);
        } finally {
          fs.closeSync(file);
        }
        onProgress?.(buf.byteLength, buf.byteLength);
        return { ok: true, data: target };
      } catch (err) {
        const e = err as BusinessError;
        lastCode = 0;
        lastMessage = e.message ?? '下载失败';
      } finally {
        req.destroy();
      }
    }
    return {
      ok: false,
      errorCode: lastCode > 0 ? `HTTP_${lastCode}` : 'DOWNLOAD_FAILED',
      message: lastMessage,
    };
  }
}

/**
 * 应用内文件缓存（替代 `expo-file-system`）。
 *
 * 目录布局 `<filesDir>/ztv-cache/<kind>/<key>`，与 Web 侧离线缓存的
 * 分类命名保持一致，便于两端共用缓存策略与清理入口。
 */
export class NativeCache {
  private static root(context: common.UIAbilityContext): string {
    const dir = `${context.filesDir}/ztv-cache`;
    if (!fs.accessSync(dir)) {
      fs.mkdirSync(dir, true);
    }
    return dir;
  }

  /** 取某个分类的缓存目录，不存在则创建 */
  static dirFor(context: common.UIAbilityContext, kind: string): string {
    const base = `${this.root(context)}/${kind}`;
    if (!fs.accessSync(base)) {
      fs.mkdirSync(base, true);
    }
    return base;
  }

  /** 缓存文件是否已存在 */
  static exists(context: common.UIAbilityContext, kind: string, key: string): boolean {
    return fs.accessSync(`${this.dirFor(context, kind)}/${key}`);
  }

  /** 读取缓存字节；不存在返回 null */
  static read(context: common.UIAbilityContext, kind: string, key: string): ArrayBuffer | null {
    const path = `${this.dirFor(context, kind)}/${key}`;
    if (!fs.accessSync(path)) {
      return null;
    }
    try {
      const size = fs.statSync(path).size;
      const buf = new ArrayBuffer(size);
      const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        fs.readSync(file.fd, buf);
      } finally {
        fs.closeSync(file);
      }
      return buf;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'cache read failed');
      return null;
    }
  }

  /** 写入缓存字节（覆盖） */
  static write(
    context: common.UIAbilityContext,
    kind: string,
    key: string,
    bytes: ArrayBuffer,
  ): boolean {
    try {
      const path = `${this.dirFor(context, kind)}/${key}`;
      const file = fs.openSync(
        path,
        fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC,
      );
      try {
        fs.writeSync(file.fd, bytes);
      } finally {
        fs.closeSync(file);
      }
      return true;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'cache write failed');
      return false;
    }
  }

  /** 统计某分类占用字节数，供「缓存管理」展示 */
  static sizeOf(context: common.UIAbilityContext, kind: string): number {
    const dir = this.dirFor(context, kind);
    let total = 0;
    try {
      for (const name of fs.listFileSync(dir)) {
        total += fs.statSync(`${dir}/${name}`).size;
      }
    } catch (err) {
      return 0;
    }
    return total;
  }

  /** 清空某分类缓存 */
  static clear(context: common.UIAbilityContext, kind: string): boolean {
    try {
      const dir = this.dirFor(context, kind);
      for (const name of fs.listFileSync(dir)) {
        fs.unlinkSync(`${dir}/${name}`);
      }
      return true;
    } catch (err) {
      return false;
    }
  }
}

/** base64 → ArrayBuffer（ArkTS 无 Buffer，手写实现避免引入三方库） */
export const base64ToBuffer = (b64: string): ArrayBuffer => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const outLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = chars.indexOf(clean[i]);
    const c1 = chars.indexOf(clean[i + 1]);
    const c2 = i + 2 < clean.length ? chars.indexOf(clean[i + 2]) : -1;
    const c3 = i + 3 < clean.length ? chars.indexOf(clean[i + 3]) : -1;
    if (c0 < 0 || c1 < 0) {
      break;
    }
    if (pos < outLen) {
      out[pos++] = (c0 << 2) | (c1 >> 4);
    }
    if (c2 >= 0 && pos < outLen) {
      out[pos++] = ((c1 & 15) << 4) | (c2 >> 2);
    }
    if (c3 >= 0 && pos < outLen) {
      out[pos++] = ((c2 & 3) << 6) | c3;
    }
  }
  return out.buffer as ArrayBuffer;
};

/** ArrayBuffer → base64 */
export const bufferToBase64 = (bytes: ArrayBuffer): string => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const view = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i += 3) {
    const b0 = view[i];
    const b1 = i + 1 < view.length ? view[i + 1] : 0;
    const b2 = i + 2 < view.length ? view[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < view.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < view.length ? chars[b2 & 63] : '=';
  }
  return out;
};

/**
 * 把本地文件交给系统打开。
 *
 * 鸿蒙 NEXT 不允许应用静默安装 APK（平台安全策略），因此更新流程在鸿蒙上
 * 必须止于「下载完成 + 拉起系统打开」。这与 Android 端不同，
 * UI 文案必须区分，否则用户会以为更新失败。
 */
export class NativeInstaller {
  static async openFile(
    context: common.UIAbilityContext,
    filePath: string,
    mimeType: string = 'application/octet-stream',
  ): Promise<boolean> {
    try {
      await context.startAbility({
        action: 'ohos.want.action.viewData',
        uri: `file://${filePath}`,
        type: mimeType,
      });
      return true;
    } catch (err) {
      const e = err as BusinessError;
      hilog.warn(DOMAIN, TAG, 'openFile failed: %{public}d %{public}s', e.code, e.message);
      return false;
    }
  }
}
