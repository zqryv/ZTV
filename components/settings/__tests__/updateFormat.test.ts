import { describeCheckResult, describeAutoCheck, formatUpdateTime } from "../updateFormat";

describe("更新面板展示文案", () => {
  it("检查中/失败/有更新/已是最新按优先级给出一行结论", () => {
    expect(describeCheckResult({
      checking: true, error: "断网", updateAvailable: true, isLatestVersion: false, remoteVersion: "2.8.1",
    }).text).toBe("正在检查…");
    expect(describeCheckResult({
      checking: false, error: "无法连接更新服务器", updateAvailable: false, isLatestVersion: false, remoteVersion: "2.8.1",
    }).tone).toBe("error");
    expect(describeCheckResult({
      checking: false, error: null, updateAvailable: true, isLatestVersion: false, remoteVersion: "2.8.1",
    }).text).toContain("发现新版本");
    expect(describeCheckResult({
      checking: false, error: null, updateAvailable: false, isLatestVersion: true, remoteVersion: "2.8.1",
    }).text).toBe("已是最新版本");
  });

  it("自动检查副标题说明国内直连与周期", () => {
    expect(describeAutoCheck(false, 6 * 3600 * 1000)).toContain("已关闭");
    expect(describeAutoCheck(true, 6 * 3600 * 1000)).toContain("国内直连");
  });

  it("时间戳格式化稳定处理空值与刚刚", () => {
    expect(formatUpdateTime(null)).toBe("—");
    expect(formatUpdateTime(Date.now())).toBe("刚刚");
  });
});
