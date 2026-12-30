import { resolveServiceWorkerUrls } from "../registerVideoCacheServiceWorker";

describe("Web HLS 分片缓存 Service Worker 路径解析", () => {
  it("在根目录部署时注册根路径 sw.js", () => {
    expect(resolveServiceWorkerUrls("/settings")).toEqual({
      scriptUrl: "/sw.js",
      scope: "/",
    });
  });

  it("在 GitHub Pages 子路径部署时保留子路径前缀", () => {
    expect(resolveServiceWorkerUrls("/ZTV/settings?x=1")).toEqual({
      scriptUrl: "/ZTV/sw.js",
      scope: "/ZTV/",
    });
    expect(resolveServiceWorkerUrls("/ZTV/")).toEqual({
      scriptUrl: "/ZTV/sw.js",
      scope: "/ZTV/",
    });
  });

  it("拒绝非法相对路径", () => {
    expect(resolveServiceWorkerUrls("ZTV/settings")).toBeNull();
  });
});
