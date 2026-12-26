/**
 * 更新失败归类单元测试（v2.7.0）。
 *
 * 这些用例全部取自真实报错文本：Android 的 OkHttp 异常、iOS 的 NSURLError、
 * Node/Hermes 的 fetch 错误，以及国内镜像返回 HTML 拦截页时抛出的自定义错误。
 *
 * 为什么值得测：用户看到的是 text1 / text2，如果归类错了，给出的建议就是错的
 * （例如明明是镜像限流却提示"更换网络"），比不提示更糟。
 */
import { classifyUpdateFailure, summarizeFailures } from "@/utils/updateErrors";

describe("classifyUpdateFailure — 网络层", () => {
  it("DNS 解析失败", () => {
    const f = classifyUpdateFailure(
      new Error("Unable to resolve host \"raw.githubusercontent.com\": No address associated with hostname"),
      "check"
    );
    expect(f.kind).toBe("network-unreachable");
    expect(f.text1).toContain("域名解析失败");
    expect(f.text2).toContain("DNS");
  });

  it("连接被重置（国内访问 GitHub 的典型表现）", () => {
    const f = classifyUpdateFailure(new Error("java.net.SocketException: Connection reset"), "download");
    expect(f.kind).toBe("network-unreachable");
    expect(f.text2).toContain("镜像");
  });

  it("连接超时", () => {
    const f = classifyUpdateFailure(new Error("ETIMEDOUT"), "check");
    expect(f.kind).toBe("network-unreachable");
  });

  it("iOS 的 NSURLError 超时", () => {
    const f = classifyUpdateFailure(new Error("The request timed out."), "download");
    expect(f.kind).toBe("network-unreachable");
  });
});

describe("classifyUpdateFailure — TLS", () => {
  it("证书链校验失败", () => {
    const f = classifyUpdateFailure(
      new Error("javax.net.ssl.SSLHandshakeException: Trust anchor for certification path not found"),
      "download"
    );
    expect(f.kind).toBe("tls");
    expect(f.text2).toContain("代理");
  });

  it("握手被中断", () => {
    const f = classifyUpdateFailure(new Error("SSL peer shut down incorrectly"), "check");
    expect(f.kind).toBe("tls");
  });
});

describe("classifyUpdateFailure — HTTP 状态", () => {
  it("403 视为镜像限流", () => {
    const f = classifyUpdateFailure(new Error("HTTP 403"), "download");
    expect(f.kind).toBe("http-status");
    expect(f.text1).toContain("403");
    expect(f.text2).toContain("稍后");
  });

  it("429 视为限流", () => {
    const f = classifyUpdateFailure(new Error("HTTP 429"), "check");
    expect(f.kind).toBe("http-status");
  });

  it("404 提示尚未构建完成", () => {
    const f = classifyUpdateFailure(new Error("HTTP 404"), "download");
    expect(f.kind).toBe("http-status");
    expect(f.text1).toContain("404");
  });

  it("5xx 提示服务暂不可用", () => {
    const f = classifyUpdateFailure(new Error("HTTP 502"), "download");
    expect(f.kind).toBe("http-status");
    expect(f.text2).toContain("稍后");
  });
});

describe("classifyUpdateFailure — 内容与续传", () => {
  it("镜像返回 HTML 拦截页", () => {
    const f = classifyUpdateFailure(new Error("镜像返回 HTML 而非 JSON（invalid content）"), "check");
    expect(f.kind).toBe("invalid-content");
    expect(f.text2).toContain("浏览器下载");
  });

  it("体积不完整", () => {
    const f = classifyUpdateFailure(new Error("下载文件不完整（期望 70635117 实得 1048576）"), "download");
    expect(f.kind).toBe("incomplete");
    expect(f.text2).toContain("续传");
  });

  it("停滞", () => {
    const f = classifyUpdateFailure(new Error("下载进度停滞，准备换源续传"), "download");
    expect(f.kind).toBe("stalled");
  });

  it("分块下载超时（v2.8.1 第十七轮）归类为 stalled，可自动续传而不是 unknown", () => {
    const f = classifyUpdateFailure(new Error("下载超时（12 秒无响应）"), "download");
    expect(f.kind).toBe("stalled");
    const g = classifyUpdateFailure(new Error("连接超时"), "download");
    expect(g.kind).toBe("network-unreachable");
  });

  it("分块内容不完整也算 incomplete", () => {
    const f = classifyUpdateFailure(new Error("分块内容不完整（第 3 块，期望 1048576 实得 512）"), "download");
    expect(f.kind).toBe("incomplete");
  });
});

describe("classifyUpdateFailure — 存储与平台", () => {
  it("空间不足", () => {
    const f = classifyUpdateFailure(new Error("ENOSPC: No space left on device"), "download");
    expect(f.kind).toBe("storage");
    expect(f.text2).toContain("空间");
  });

  it("平台不支持应用内下载", () => {
    const f = classifyUpdateFailure(new Error("当前平台不支持应用内下载"), "download");
    expect(f.kind).toBe("unsupported");
  });
});

describe("classifyUpdateFailure — 兜底", () => {
  it("无法识别的错误按阶段给默认文案", () => {
    expect(classifyUpdateFailure(new Error("something weird"), "check").text1).toBe("检查更新失败");
    expect(classifyUpdateFailure(new Error("something weird"), "download").text1).toBe("下载失败");
    expect(classifyUpdateFailure(new Error("something weird"), "install").text1).toBe("安装失败");
  });

  it("非 Error 对象也能处理", () => {
    expect(classifyUpdateFailure("plain string error", "download").kind).toBe("unknown");
    expect(classifyUpdateFailure(null, "download").kind).toBe("unknown");
  });
});

describe("classifyUpdateFailure — 校验与源汇总（v3.1）", () => {
  it("SHA-256 不匹配归为 checksum，并提示清理换源", () => {
    const f = classifyUpdateFailure(new Error("安装包校验未通过（SHA-256 不匹配）"), "download");
    expect(f.kind).toBe("checksum");
    expect(f.text1).toContain("校验失败");
    expect(f.text2).toContain("换源");
  });

  it("verifyFailed 标记也能识别为 checksum", () => {
    const err: any = new Error("hash mismatch");
    err.verifyFailed = true;
    expect(classifyUpdateFailure(err, "download").kind).toBe("checksum");
  });

  it("没有可用下载源归为 no-source", () => {
    const f = classifyUpdateFailure(new Error("没有可用的下载地址"), "download");
    expect(f.kind).toBe("no-source");
    expect(f.text1).toContain("所有下载源");
  });

  it("用户取消归为 cancelled", () => {
    expect(classifyUpdateFailure(new Error("已取消"), "download").kind).toBe("cancelled");
  });

  it("全部校验失败时汇总提示检查网络劫持或浏览器下载", () => {
    const s = summarizeFailures([
      classifyUpdateFailure(new Error("安装包校验未通过（SHA-256 不匹配）"), "download"),
      classifyUpdateFailure(new Error("hash mismatch"), "download"),
    ]);
    expect(s.text1).toContain("校验失败");
    expect(s.text2).toContain("2 个下载源");
    expect(s.text2).toContain("浏览器下载");
  });

  it("三大运营商网络全不通时提示换网络并说明已尝试源数量", () => {
    const s = summarizeFailures([
      classifyUpdateFailure(new Error("Connection reset"), "download"),
      classifyUpdateFailure(new Error("ETIMEDOUT"), "download"),
      classifyUpdateFailure(new Error("Unable to resolve host"), "download"),
    ]);
    expect(s.text1).toContain("所有更新通道均无法连接");
    expect(s.text2).toContain("联通 / 电信 / 移动");
    expect(s.text2).toContain("3 个国内加速镜像");
  });
});

describe("summarizeFailures", () => {
  it("全部源都连不上时明确告知换网络", () => {
    const s = summarizeFailures([
      classifyUpdateFailure(new Error("Connection reset"), "download"),
      classifyUpdateFailure(new Error("ETIMEDOUT"), "download"),
    ]);
    expect(s.text1).toContain("所有更新通道均无法连接");
    expect(s.text2).toContain("更换网络");
  });

  it("镜像返回无效内容时提示稍后重试", () => {
    const s = summarizeFailures([
      classifyUpdateFailure(new Error("镜像返回 HTML 而非 JSON（invalid content）"), "download"),
      classifyUpdateFailure(new Error("HTTP 403"), "download"),
    ]);
    expect(s.text1).toContain("镜像通道暂时不可用");
  });

  it("空失败列表给通用兜底", () => {
    const s = summarizeFailures([]);
    expect(s.text1).toBe("更新失败");
  });
});
