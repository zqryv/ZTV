import React, { useRef, useState, useEffect, useCallback } from "react";
import { View, StyleSheet, Text, ActivityIndicator, Pressable } from "react-native";
import { Video, ResizeMode, AVPlaybackStatus } from "expo-av";
import { useKeepAwake } from "expo-keep-awake";

interface LivePlayerProps {
  streamUrl: string | null;
  /** 同频道候选线路（含首选与备用线路）；缺省时只使用 streamUrl */
  candidateUrls?: string[];
  /** 静态线路全部失败后的动态取流兜底（如央视网 pa:// 现取最新 HLS） */
  resolveDynamicUrls?: () => Promise<string[]>;
  channelTitle?: string | null;
  onPlaybackStatusUpdate: (status: AVPlaybackStatus) => void;
}

/** 单条线路起播超时：12s 未起播立即自动切下一条，避免死源干等 */
const LINE_START_TIMEOUT = 12000;

interface PlayerSession {
  token: number;
  urls: string[];
  index: number;
  loading: boolean;
  failed: boolean;
  dynamicTried: boolean;
  note: string;
}

export default function LivePlayer({
  streamUrl,
  candidateUrls,
  resolveDynamicUrls,
  channelTitle,
  onPlaybackStatusUpdate,
}: LivePlayerProps) {
  const video = useRef<Video>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tokenSeq = useRef(0);
  const sessionRef = useRef<PlayerSession>({
    token: 0,
    urls: [],
    index: 0,
    loading: false,
    failed: false,
    dynamicTried: false,
    note: "",
  });
  const [, setRenderTick] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const rerender = useCallback(() => setRenderTick((v) => v + 1), []);
  const candidateKey = (candidateUrls || []).join("\n");

  useKeepAwake();

  const clearTimer = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const handleLineFailureRef = useRef<(reason: string) => void>(() => {});
  const armTimer = useCallback(
    (token: number) => {
      clearTimer();
      timeoutRef.current = setTimeout(() => {
        if (sessionRef.current.token !== token) return;
        handleLineFailureRef.current("起播超时");
      }, LINE_START_TIMEOUT);
    },
    [clearTimer]
  );

  // 线路失败：依次尝试下一条静态备用线 → 动态接口现取 → 全部失败后给出明确提示与重试入口
  const handleLineFailure = useCallback(
    (reason: string) => {
      const s = sessionRef.current;
      if (s.failed || !s.urls.length) return;
      clearTimer();

      if (s.index + 1 < s.urls.length) {
        s.index += 1;
        s.loading = true;
        s.note = `${reason}，正在切换线路 ${s.index + 1}/${s.urls.length}…`;
        armTimer(s.token);
        rerender();
        return;
      }

      if (resolveDynamicUrls && !s.dynamicTried) {
        s.dynamicTried = true;
        s.loading = true;
        s.note = "静态线路不可用，正在从央视官方接口获取最新直播地址…";
        rerender();
        const startToken = s.token;
        resolveDynamicUrls()
          .then((extra) => {
            const cur = sessionRef.current;
            if (cur.token !== startToken || cur.failed) return;
            const known = new Set(cur.urls);
            const fresh = (extra || []).filter((u) => u && !known.has(u));
            if (fresh.length > 0) {
              cur.urls = [...cur.urls, ...fresh];
              cur.index += 1;
              cur.loading = true;
              cur.note = `已获取官方动态地址，正在播放线路 ${cur.index + 1}/${cur.urls.length}…`;
              armTimer(cur.token);
              rerender();
            } else {
              cur.failed = true;
              cur.loading = false;
              cur.note = `${reason}，官方动态接口也未返回可用地址（已尝试全部线路）`;
              rerender();
            }
          })
          .catch(() => {
            const cur = sessionRef.current;
            if (cur.token !== startToken) return;
            cur.failed = true;
            cur.loading = false;
            cur.note = `${reason}，动态取流失败（可点击重试）`;
            rerender();
          });
        return;
      }

      s.failed = true;
      s.loading = false;
      s.note = `${reason}（已尝试 ${s.urls.length} 条线路仍无法播放，可按重试或换台）`;
      rerender();
    },
    [clearTimer, rerender, resolveDynamicUrls, armTimer]
  );

  handleLineFailureRef.current = handleLineFailure;

  // 切台 / 换源 / 手动重试：重置会话与候选列表
  useEffect(() => {
    clearTimer();
    const base = streamUrl
      ? Array.from(new Set([streamUrl, ...(candidateUrls || [])].filter(Boolean)))
      : [];
    tokenSeq.current += 1;
    sessionRef.current = {
      token: tokenSeq.current,
      urls: base,
      index: 0,
      loading: base.length > 0,
      failed: false,
      dynamicTried: false,
      note: "",
    };
    if (base.length > 0) {
      armTimer(sessionRef.current.token);
    }
    rerender();
    return () => clearTimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUrl, candidateKey, retryToken, clearTimer]);

  const handlePlaybackStatusUpdate = (status: AVPlaybackStatus) => {
    const s = sessionRef.current;
    if (status.isLoaded) {
      if (status.isPlaying) {
        // 起播成功后不再按起播超时切线，避免正常缓冲被误判；流断开仍由 onError 兜底
        clearTimer();
        s.loading = false;
        s.failed = false;
        s.note = "";
        rerender();
      } else if (status.isBuffering && !s.failed) {
        s.loading = true;
        rerender();
      }
    } else if (status.error) {
      handleLineFailure("线路连接失败");
      return;
    }
    onPlaybackStatusUpdate(status);
  };

  if (!streamUrl) {
    return (
      <View style={styles.container}>
        <Text style={styles.messageText}>按向下键选择频道</Text>
      </View>
    );
  }

  const s = sessionRef.current;
  const currentUrl = s.urls[s.index] || streamUrl;

  if (s.failed) {
    return (
      <View style={styles.container}>
        <Text style={styles.messageTitle}>当前频道暂时无法播放</Text>
        <Text style={styles.messageText}>{s.note || "所有候选线路均连接失败"}</Text>
        <Pressable
          accessibilityLabel="重新连接当前频道"
          focusable
          onPress={() => setRetryToken((v) => v + 1)}
          style={({ focused }) => [styles.retryButton, focused && styles.retryButtonFocused]}
        >
          {({ focused }) => (
            <Text style={[styles.retryButtonText, focused && styles.retryButtonTextFocused]}>
              重新连接
            </Text>
          )}
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Video
        key={`${currentUrl}::${s.token}::${s.index}`}
        ref={video}
        style={styles.video}
        source={{ uri: currentUrl }}
        resizeMode={ResizeMode.CONTAIN}
        shouldPlay
        onPlaybackStatusUpdate={handlePlaybackStatusUpdate}
        onError={() => {
          handleLineFailure("播放器报错");
        }}
      />
      {s.loading && (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#fff" />
          <Text style={styles.messageText}>{s.note || "加载中..."}</Text>
          {s.urls.length > 1 && (
            <Text style={styles.lineIndicator}>
              线路 {s.index + 1}/{s.urls.length}
            </Text>
          )}
        </View>
      )}
      {channelTitle && !s.loading && (
        <View style={styles.overlay}>
          <Text style={styles.title}>{channelTitle}</Text>
        </View>
      )}
      {!s.loading && s.urls.length > 1 && (
        <View style={styles.lineBadge}>
          <Text style={styles.lineBadgeText}>
            线路 {s.index + 1}/{s.urls.length}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#000",
  },
  video: {
    flex: 1,
    alignSelf: "stretch",
  },
  overlay: {
    position: "absolute",
    top: 20,
    left: 20,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    padding: 10,
    borderRadius: 5,
  },
  title: {
    color: "#fff",
    fontSize: 18,
  },
  lineBadge: {
    position: "absolute",
    bottom: 24,
    right: 24,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  lineBadgeText: {
    color: "#B7FFE4",
    fontSize: 13,
    fontWeight: "600",
  },
  lineIndicator: {
    color: "#9CFFE4",
    fontSize: 14,
    marginTop: 8,
  },
  messageTitle: {
    color: "#fff",
    fontSize: 22,
    fontWeight: "700",
    marginBottom: 12,
  },
  messageText: {
    color: "#fff",
    fontSize: 16,
    marginTop: 10,
    textAlign: "center",
    paddingHorizontal: 32,
  },
  retryButton: {
    marginTop: 24,
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: "rgba(0, 230, 168, 0.2)",
    borderWidth: 2,
    borderColor: "transparent",
  },
  retryButtonFocused: {
    borderColor: "#9CFFE4",
    backgroundColor: "rgba(0, 230, 168, 0.34)",
  },
  retryButtonText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "700",
  },
  retryButtonTextFocused: {
    color: "#9CFFE4",
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
});
