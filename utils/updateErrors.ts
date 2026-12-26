/**
 * 更新失败原因归类与用户可读提示（早期版本 国内网络更新优化）。
 *
 * 为什么单独抽一层
 * ----------------
 * 之前的失败提示只有一句「下载失败，可尝试浏览器下载」，用户无法判断到底是
 * 断网、被墙、镜像返回了错误页，还是文件不完整，也不知道「该做什么」。
 * 国内网络环境下的失败大多集中在少数几类：
 *   - DNS 污染 / TCP 握手被重置（GitHub 直连最常见）；
 *   - TLS 握手失败（证书校验 / SNI 被干扰）；
 *   - 代理返回 200 但内容是 HTML 错误页（镜像限流 / 需登录）；
 *   - 连接建立后长时间零字节（限速到不可用）；
 *   - 下到一半停滞（长连接被中间设备踢掉）。
 *
 * 这里把它们归类成枚举，并针对每类给出**具体动作建议**，让用户在电视上
 * 也能一眼知道怎么办。归类逻辑是纯函数，可被单元测试覆盖。
 */

/** 失败类别 */
export type UpdateFailureKind =
  | "network-unreachable" // 连不上（DNS / 握手 / 超时）
  | "tls" // 证书或 TLS 握手问题
  | "http-status" // 收到 4xx / 5xx
  | "invalid-content" // 200 但内容不是安装包（镜像错误页）
  | "checksum" // SHA-256 / 长度校验不通过（文件损坏或被劫持）
  | "no-source" // 所有候选下载源均不可用
  | "stalled" // 连上了但长时间无数据
  | "incomplete" // 下载完成但体积不对
  | "storage" // 本地写入失败
  | "unsupported" // 平台不支持应用内下载
  | "cancelled" // 用户主动取消
  | "unknown";

export interface UpdateFailure {
  kind: UpdateFailureKind;
  /** 面向用户的一句话说明 */
  text1: string;
  /** 面向用户的具体建议 */
  text2: string;
  /** 原始错误，便于日志排查 */
  raw: string;
}

/** 从任意错误对象里稳妥地取出文本 */
function toText(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * 归类一次更新失败。
 *
 * @param error 捕获到的错误
 * @param stage 失败发生的阶段，用于把「同一类错误」在不同环节给出不同建议
 */
export function classifyUpdateFailure(
  error: unknown,
  stage: "check" | "download" | "install"
): UpdateFailure {
  const raw = toText(error);
  const lower = raw.toLowerCase();

  const make = (
    kind: UpdateFailureKind,
    text1: string,
    text2: string
  ): UpdateFailure => ({ kind, text1, text2, raw });

  // ── 用户主动取消（不算失败，store 会单独处理，这里兜底） ────────────────
  if (/已取消|canceled|cancelled|abort/.test(lower)) {
    return make("cancelled", "已取消更新", "已保留已下载的分块，点击「继续下载」可接着下。");
  }

  // ── 校验失败：必须排在「体积不完整 / 分块」之前，避免被泛化为普通不完整 ──
  if (/sha-?256|checksum|hash mismatch|verifyfailed|校验未通过|校验失败|安装包校验/.test(lower)) {
    return make(
      "checksum",
      "安装包校验失败（SHA-256 不匹配）",
      "下载内容与更新清单不一致，可能被网络中间设备篡改或镜像返回了坏包。应用已清理损坏文件并自动换源重试；若仍失败，请更换网络后重试或使用「浏览器下载」。"
    );
  }
  if (/没有可用的下载源|没有可用地址|没有可用的下载地址|所有源均不可用|all sources failed/.test(lower)) {
    return make(
      "no-source",
      "所有下载源均不可用",
      "已尝试自有 Pages 源、GitHub 直连与国内加速镜像，当前网络下均未成功。请稍后重试、切换网络，或使用「浏览器下载」。"
    );
  }

  // ── 网络层：DNS / 连接失败 / 握手被重置 ──────────────────────────────
  if (
    /unable to resolve host|nodename nor servname|enotfound|eai_again|unknownhost/.test(lower)
  ) {
    return make(
      "network-unreachable",
      "域名解析失败",
      "当前网络可能无法解析 GitHub 域名。请检查路由器 DNS，或改用「国内优先」通道后重试。"
    );
  }
  if (
    /connection reset|econnreset|connection refused|econnrefused|network is unreachable|enetunreach|host is unreachable|connection timed out|etimedout|timeout|timed out|连接超时|请求超时|握手超时/.test(
      lower
    )
  ) {
    return make(
      "network-unreachable",
      stage === "check" ? "无法连接更新服务器" : "与下载服务器的连接中断",
      "GitHub 在当前网络下可能被阻断。应用已自动尝试国内加速镜像并退避重试；如仍失败，可用「浏览器下载」或更换网络后重试。"
    );
  }

  // ── TLS 层 ──────────────────────────────────────────────────────────
  if (/ssl|tls|certificate|handshake|cert_path|trust anchor/.test(lower)) {
    return make(
      "tls",
      "安全连接建立失败",
      "可能是网络中间设备干扰了 HTTPS。请关闭代理 / VPN 后重试，或改用「浏览器下载」。"
    );
  }

  // ── HTTP 状态 ───────────────────────────────────────────────────────
  /**
   * 只匹配显式的状态码写法（`HTTP 403` / `status: 502`）。
   *
   * 踩过的坑：早先用了宽松的 `\b(4\d{2}|5\d{2})\b`，结果错误信息里的
   * 字节数「实得 512」被当成 HTTP 512，把「下载不完整」误报成「服务器错误」，
   * 用户会被引导去「稍后重试」，而实际上他应该点重试继续续传。
   */
  const statusMatch =
    raw.match(/HTTP[^\d]{0,3}(\d{3})/i) || raw.match(/\bstatus(?:\s*code)?\s*[:=]\s*(\d{3})\b/i);
  if (statusMatch) {
    const code = parseInt(statusMatch[1], 10);
    if (code === 403 || code === 429) {
      return make(
        "http-status",
        `镜像限流（${code}）`,
        "当前加速镜像请求过多。请稍后重试，或切换到其它通道。"
      );
    }
    if (code === 404) {
      return make(
        "http-status",
        "安装包不存在（404）",
        "该版本可能尚未构建完成。请稍后重试，或前往 Release 页面手动下载。"
      );
    }
    return make(
      "http-status",
      `服务器返回 ${code}`,
      "更新服务暂时不可用。请稍后重试，或使用「浏览器下载」。"
    );
  }

  // ── 内容校验 ────────────────────────────────────────────────────────
  if (/不是安装包|invalid package|not a zip|html/.test(lower)) {
    return make(
      "invalid-content",
      "镜像返回了错误内容",
      "加速镜像可能已失效或需要人机校验。请切换通道 / 重试，或使用「浏览器下载」。"
    );
  }
  if (/不完整|incomplete|size mismatch|体积/.test(lower)) {
    return make(
      "incomplete",
      "安装包下载不完整",
      "网络在传输中断开。应用会保留已下载部分并续传，请点击重试继续。"
    );
  }
  /**
   * 分块下载超时（「下载超时（N 秒无响应）」）在 v2.8.1 第十七轮之前会落入
   * unknown，导致上层认为「不可续传」直接中止 —— 这是 88% 卡住中断的根因之一。
   * 现在明确归类为 stalled（可自动续传）。
   */
  if (/停滞|stall|下载超时|读取超时|无响应/.test(lower)) {
    return make(
      "stalled",
      "下载长时间无进展",
      "连接被限速或中断。应用会自动清理瞬断冷却并从已下载位置继续；也可点击重试。"
    );
  }
  if (/忽略.{0,8}range|不支持 range/i.test(raw)) {
    return make(
      "invalid-content",
      "镜像不支持分块下载",
      "该镜像无法按范围返回字节，已自动停用它并切换到其它镜像。若全部镜像均如此，请使用「浏览器下载」。"
    );
  }
  if (/增量|分块|拼装/.test(raw)) {
    return make(
      "incomplete",
      "安装包分块不完整",
      "已自动退回整包下载，请点击重试继续；若仍失败，请使用「浏览器下载」。"
    );
  }

  // ── 本地存储 ────────────────────────────────────────────────────────
  if (/enospc|no space|space left|存储|write failed|eacces|permission denied/.test(lower)) {
    return make(
      "storage",
      "本地写入失败",
      "设备存储空间可能不足，或应用无写入权限。请清理空间后重试。"
    );
  }

  if (/不支持应用内下载/.test(raw)) {
    return make(
      "unsupported",
      "当前平台不支持应用内安装",
      "请在浏览器中下载对应安装包后手动安装。"
    );
  }

  return make(
    "unknown",
    stage === "check" ? "检查更新失败" : stage === "install" ? "安装失败" : "下载失败",
    "请稍后重试；若持续失败，可用「浏览器下载」获取安装包。"
  );
}

/**
 * 把多个候选源的失败原因汇总成一句人话。
 *
 * 全部源都失败时，用户最需要知道的是「是不是所有路都断了」——
 * 这决定了他是该换网络，还是该等一会儿再试。
 */
export function summarizeFailures(failures: UpdateFailure[]): { text1: string; text2: string } {
  if (failures.length === 0) {
    return { text1: "更新失败", text2: "请稍后重试。" };
  }
  const kinds = new Set(failures.map((f) => f.kind));
  const sourceCount = failures.length;

  if (kinds.size === 1 && kinds.has("checksum")) {
    return {
      text1: "安装包校验失败（文件损坏）",
      text2: `已尝试 ${sourceCount} 个下载源并校验 SHA-256，内容均与清单不一致。请检查网络是否被劫持，或改用「浏览器下载」。`,
    };
  }
  if (kinds.size === 1 && kinds.has("network-unreachable")) {
    return {
      text1: "所有更新通道均无法连接",
      text2: `已尝试自有 Pages 源、GitHub 直连与 ${sourceCount} 个国内加速镜像并自动重试，当前网络（联通 / 电信 / 移动）仍无法访问更新服务器。请更换网络（如手机热点）后重试，或用「浏览器下载」。`,
    };
  }
  if (kinds.has("no-source")) {
    return {
      text1: "所有下载源均不可用",
      text2: "已尝试的下载源均未返回有效安装包。请稍后重试、切换网络，或使用「浏览器下载」。",
    };
  }
  if (kinds.has("checksum")) {
    return {
      text1: "安装包校验失败（文件损坏）",
      text2: "部分下载源返回了损坏内容，已自动清理并换源重试。请重新点击更新，或使用「浏览器下载」。",
    };
  }
  if (kinds.has("invalid-content") || kinds.has("http-status")) {
    return {
      text1: "镜像通道暂时不可用",
      text2: "已尝试的加速镜像均未返回有效安装包。请稍后重试，或使用「浏览器下载」。",
    };
  }
  const first = failures[0];
  return { text1: first.text1, text2: first.text2 };
}
