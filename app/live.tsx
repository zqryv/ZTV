import React, { useState, useEffect, useCallback } from "react";
import {
  View,
  FlatList,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Modal,
  HWEvent,
  Text,
} from "react-native";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Tv, Settings, X } from "lucide-react-native";
import LivePlayer from "@/components/LivePlayer";
import KaraokeScreen from "@/components/karaoke/KaraokeScreen";
import { fetchAndParseM3u, getPlayableUrl, Channel } from "@/services/m3u";
import {
  fetchCntvLiveUrls,
  getStaticStreamCandidates,
  isValidCntvCode,
} from "@/services/liveTv";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { useSettingsStore } from "@/stores/settingsStore";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { DeviceUtils } from "@/utils/DeviceUtils";
import { Colors } from "@/constants/Colors";
import { FocusablePressable } from "@/components/FocusablePressable";
import { LIVE_SLOT_LABELS, isLiveSourceSlot, LiveSourceSlot } from "@/constants/LiveSources";

export default function LiveScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ slot?: string }>();
  // 当前入口槽位：tv 为纯电视直播，mtv 为 KTV 点歌「K歌」
  const [activeSlot, setActiveSlot] = useState<LiveSourceSlot>(() =>
    isLiveSourceSlot(params.slot) ? params.slot : "tv"
  );

  const { liveSources, liveBindings, loadLiveSources } = useSettingsStore();

  // 响应式布局配置
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { deviceType, spacing } = responsiveConfig;

  const [channels, setChannels] = useState<Channel[]>([]);
  const [groupedChannels, setGroupedChannels] = useState<Record<string, Channel[]>>({});
  const [channelGroups, setChannelGroups] = useState<string[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<string>("");

  const [currentChannelIndex, setCurrentChannelIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isChannelListVisible, setIsChannelListVisible] = useState(false);

  // 路由参数变化时同步槽位（例如从首页重新进入）
  useEffect(() => {
    setActiveSlot(isLiveSourceSlot(params.slot) ? params.slot : "tv");
  }, [params.slot]);

  // 加载用户自定义直播源配置（CK-TV 移植绑定源已移除，频道全部来自用户添加的 M3U）
  useEffect(() => {
    loadLiveSources();
  }, [loadLiveSources]);

  const boundSource = React.useMemo(() => {
    const id = liveBindings[activeSlot];
    if (!id) return null;
    return liveSources.find((s) => s.id === id) || null;
  }, [activeSlot, liveBindings, liveSources]);

  const m3uUrl = activeSlot === "tv" ? boundSource?.url || "" : "";

  const currentChannel = channels.length > 0 ? channels[currentChannelIndex] : null;
  const selectedChannelUrl = currentChannel ? getPlayableUrl(currentChannel.url) : null;
  const candidateUrls = React.useMemo(
    () => (currentChannel ? getStaticStreamCandidates(currentChannel) : []),
    [currentChannel]
  );
  // 动态取流频道号：用户 M3U 的 tvg-id 若为 pa:// 央视频道号则启用官方接口现取兜底
  const currentChannelCode =
    currentChannel && isValidCntvCode(currentChannel.tvgId || "")
      ? currentChannel.tvgId
      : undefined;
  const handleResolveDynamicUrls = React.useCallback(async (): Promise<string[]> => {
    if (!currentChannelCode) return [];
    return fetchCntvLiveUrls(currentChannelCode, 5000);
  }, [currentChannelCode]);

  useEffect(() => {
    let cancelled = false;
    const loadChannels = async () => {
      // 未配置源：清空状态，展示引导页
      if (!m3uUrl) {
        setChannels([]);
        setGroupedChannels({});
        setChannelGroups([]);
        setSelectedGroup("");
        setCurrentChannelIndex(0);
        setIsLoading(false);
        return;
      }
      setIsLoading(true);
      const parsedChannels = await fetchAndParseM3u(m3uUrl);
      if (cancelled) return;
      setChannels(parsedChannels);
      setCurrentChannelIndex(0);

      const groups: Record<string, Channel[]> = parsedChannels.reduce((acc, channel) => {
        const groupName = channel.group || "Other";
        if (!acc[groupName]) {
          acc[groupName] = [];
        }
        acc[groupName].push(channel);
        return acc;
      }, {} as Record<string, Channel[]>);

      const groupNames = Object.keys(groups);
      setGroupedChannels(groups);
      setChannelGroups(groupNames);
      setSelectedGroup(groupNames[0] || "");

      setIsLoading(false);
    };
    loadChannels();
    return () => {
      cancelled = true;
    };
  }, [m3uUrl]);

  const handleSelectChannel = (channel: Channel) => {
    const globalIndex = channels.findIndex((c) => c.id === channel.id);
    if (globalIndex !== -1) {
      setCurrentChannelIndex(globalIndex);
      setIsChannelListVisible(false);
    }
  };

  const changeChannel = useCallback(
    (direction: "next" | "prev") => {
      if (channels.length === 0) return;
      const newIndex =
        direction === "next"
          ? (currentChannelIndex + 1) % channels.length
          : (currentChannelIndex - 1 + channels.length) % channels.length;
      setCurrentChannelIndex(newIndex);
    },
    [channels, currentChannelIndex]
  );

  // 电视直播仅处理换台与频道列表：不劫持频道名浮层，不干扰 K歌 内部遥控器操作
  const handleTVEvent = useCallback(
    (event: HWEvent) => {
      if (deviceType !== "tv" || activeSlot !== "tv") return;
      if (isChannelListVisible) {
        if (event.eventType === "back") setIsChannelListVisible(false);
        return;
      }
      if (event.eventType === "down") setIsChannelListVisible(true);
      else if (event.eventType === "left") changeChannel("prev");
      else if (event.eventType === "right") changeChannel("next");
    },
    [changeChannel, isChannelListVisible, deviceType, activeSlot]
  );

  useSafeTVEventHandler(deviceType === "tv" ? handleTVEvent : () => {});

  const isMobile = deviceType === "mobile";
  const minTouchTarget = DeviceUtils.getMinTouchTargetSize();

  // 动态样式
  const dynamicStyles = createResponsiveStyles(deviceType, spacing, minTouchTarget);

  // 未配置 / 加载失败引导页（统一卡片式空状态，无 emoji）
  const renderEmptyState = () => (
    <View style={dynamicStyles.emptyContainer}>
      <View style={dynamicStyles.emptyCard}>
        <View style={dynamicStyles.emptyIcon}>
          <Tv size={isMobile ? 30 : 38} color={Colors.brand.accent} />
        </View>
        <ThemedText style={dynamicStyles.emptyTitle}>
          {m3uUrl
            ? `${LIVE_SLOT_LABELS[activeSlot]} 源的频道加载失败`
            : `${LIVE_SLOT_LABELS[activeSlot]} 入口尚未配置直播源`}
        </ThemedText>
        <ThemedText style={dynamicStyles.emptySubtitle}>
          {m3uUrl
            ? `当前源「${boundSource?.name || ""}」未解析到任何频道，请检查地址是否正确或在设置中测试连接。`
            : `可在设置中添加 M3U 直播源，并将它绑定到 ${LIVE_SLOT_LABELS[activeSlot]} 入口。`}
        </ThemedText>

        {/* 入口切换（电视 / K歌） */}
        <View style={dynamicStyles.slotSwitcher}>
          {(["tv", "mtv"] as LiveSourceSlot[]).map((slot) => {
            const selected = activeSlot === slot;
            return (
              <FocusablePressable
                key={slot}
                onPress={() => setActiveSlot(slot)}
                style={[dynamicStyles.slotButton, selected && dynamicStyles.slotButtonActive]}
                focusStyle={selected ? dynamicStyles.slotButtonFocusedActive : dynamicStyles.slotButtonFocused}
                accessibilityLabel={`切换到 ${LIVE_SLOT_LABELS[slot]}`}
              >
                <Text style={[dynamicStyles.slotButtonText, selected && dynamicStyles.slotButtonTextActive]}>
                  {LIVE_SLOT_LABELS[slot]}
                </Text>
              </FocusablePressable>
            );
          })}
        </View>

        <FocusablePressable
          onPress={() => router.push("/settings")}
          style={dynamicStyles.primaryButton}
          focusStyle={dynamicStyles.primaryButtonFocused}
          accessibilityLabel="前往设置"
        >
          <Settings size={18} color={Colors.brand.onAccent} />
          <Text style={dynamicStyles.primaryButtonText}>前往设置</Text>
        </FocusablePressable>
        <ThemedText style={dynamicStyles.emptyHint}>遥控器：左右换台 · 下键打开频道列表</ThemedText>
      </View>
    </View>
  );

  const renderLiveContent = () => (
    <>
      <LivePlayer
        streamUrl={selectedChannelUrl}
        candidateUrls={candidateUrls}
        resolveDynamicUrls={currentChannelCode ? handleResolveDynamicUrls : undefined}
        onPlaybackStatusUpdate={() => {}}
      />

      {/* 直播播放画面左上角保持完全纯净：无任何槽位胶囊、源名、频道名或多余文字浮层。 */}
      {isLoading && channels.length === 0 ? (
        <View style={dynamicStyles.centerLoading}>
          <ActivityIndicator size="large" color={Colors.brand.accent} />
        </View>
      ) : null}

      {channels.length === 0 && !isLoading ? renderEmptyState() : null}

      <Modal
        animationType="fade"
        transparent={true}
        visible={isChannelListVisible}
        onRequestClose={() => setIsChannelListVisible(false)}
      >
        <View style={dynamicStyles.modalBackdrop}>
          <View style={dynamicStyles.modalPanel}>
            <View style={dynamicStyles.modalHeader}>
              <View style={dynamicStyles.modalTitleRow}>
                <Tv size={20} color={Colors.brand.accent} />
                <Text style={dynamicStyles.modalTitle}>选择频道</Text>
                {channels.length > 0 ? (
                  <Text style={dynamicStyles.modalCount}>{channels.length} 个频道</Text>
                ) : null}
              </View>
              <FocusablePressable
                onPress={() => setIsChannelListVisible(false)}
                style={dynamicStyles.modalClose}
                focusStyle={dynamicStyles.modalCloseFocused}
                accessibilityLabel="关闭频道列表"
              >
                <X size={18} color={Colors.text.secondary} />
              </FocusablePressable>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={dynamicStyles.groupBar}
              contentContainerStyle={dynamicStyles.groupBarContent}
            >
              {channelGroups.map((group) => {
                const selected = selectedGroup === group;
                return (
                  <FocusablePressable
                    key={group}
                    onPress={() => setSelectedGroup(group)}
                    style={[dynamicStyles.channelChip, selected && dynamicStyles.channelChipActive]}
                    focusStyle={selected ? dynamicStyles.chipFocusedActive : dynamicStyles.chipFocused}
                    accessibilityLabel={`分组 ${group}`}
                  >
                    <Text
                      style={[dynamicStyles.channelChipText, selected && dynamicStyles.channelChipTextActive]}
                      numberOfLines={1}
                    >
                      {group}
                    </Text>
                  </FocusablePressable>
                );
              })}
            </ScrollView>

            <View style={dynamicStyles.channelListWrap}>
              {isLoading ? (
                <ActivityIndicator size="large" color={Colors.brand.accent} style={dynamicStyles.modalLoading} />
              ) : (
                <FlatList
                  data={groupedChannels[selectedGroup] || []}
                  keyExtractor={(item, index) => `${item.id}-${item.group}-${index}`}
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={dynamicStyles.channelListContent}
                  renderItem={({ item }) => {
                    const isCurrent = channels[currentChannelIndex]?.id === item.id;
                    return (
                      <FocusablePressable
                        onPress={() => handleSelectChannel(item)}
                        hasTVPreferredFocus={isCurrent}
                        style={[dynamicStyles.channelItem, isCurrent && dynamicStyles.channelItemActive]}
                        focusStyle={isCurrent ? dynamicStyles.channelItemFocusedActive : dynamicStyles.channelItemFocused}
                        accessibilityLabel={item.name || "Unknown Channel"}
                      >
                        <View style={dynamicStyles.channelRow}>
                          <View style={[dynamicStyles.channelDot, isCurrent && dynamicStyles.channelDotActive]} />
                          <Text
                            style={[dynamicStyles.channelItemText, isCurrent && dynamicStyles.channelItemTextActive]}
                            numberOfLines={1}
                          >
                            {item.name || "Unknown Channel"}
                          </Text>
                          {isCurrent ? <Text style={dynamicStyles.channelNow}>播放中</Text> : null}
                        </View>
                      </FocusablePressable>
                    );
                  }}
                />
              )}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );

  // K歌：进入即渲染 KTV 点歌与播放界面，不走 M3U 空状态引导
  if (activeSlot === "mtv") {
    const karaokeContent = (
      <ThemedView style={[commonStyles.container, dynamicStyles.container]}>
        <KaraokeScreen />
      </ThemedView>
    );
    if (deviceType === "tv") return karaokeContent;
    return (
      <ResponsiveNavigation>
        <ResponsiveHeader title="K歌" showBackButton />
        {karaokeContent}
      </ResponsiveNavigation>
    );
  }

  const content = (
    <ThemedView style={[commonStyles.container, dynamicStyles.container]}>
      {renderLiveContent()}
    </ThemedView>
  );

  // 根据设备类型决定是否包装在响应式导航中
  if (deviceType === "tv") {
    return content;
  }

  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="直播" showBackButton />
      {content}
    </ResponsiveNavigation>
  );
}

const createResponsiveStyles = (deviceType: string, spacing: number, minTouchTarget: number) => {
  const isMobile = deviceType === "mobile";
  const isTablet = deviceType === "tablet";
  const panelWidth = isMobile ? "100%" : isTablet ? 420 : 480;

  const focusRing = {
    borderWidth: 4,
    borderColor: "#9CFFE4",
    shadowColor: Colors.brand.accent,
    shadowOpacity: 1,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
    elevation: 12,
  } as const;

  const focusOnAccent = {
    borderWidth: 4,
    borderColor: "#FFFFFF",
    shadowColor: "#FFFFFF",
    shadowOpacity: 0.95,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
    elevation: 12,
  } as const;

  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: Colors.surface.base,
    },
    centerLoading: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
      justifyContent: "center",
      zIndex: 4,
    },

    // 空状态引导卡
    emptyContainer: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(0,0,0,0.86)",
      padding: spacing * 1.5,
    },
    emptyCard: {
      width: "100%",
      maxWidth: 520,
      alignItems: "center",
      paddingHorizontal: spacing * 1.5,
      paddingVertical: spacing * 2,
      borderRadius: 18,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    emptyIcon: {
      width: isMobile ? 56 : 68,
      height: isMobile ? 56 : 68,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(0,230,168,0.14)",
      marginBottom: spacing,
    },
    emptyTitle: {
      fontSize: isMobile ? 18 : 22,
      fontWeight: "800",
      color: Colors.text.primary,
      textAlign: "center",
      marginBottom: spacing * 0.6,
    },
    emptySubtitle: {
      fontSize: isMobile ? 13 : 14,
      color: Colors.text.secondary,
      textAlign: "center",
      lineHeight: isMobile ? 20 : 22,
      marginBottom: spacing * 1.2,
    },
    slotSwitcher: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      marginBottom: spacing,
    },
    slotButton: {
      minHeight: Math.max(40, Math.round(minTouchTarget * 0.86)),
      paddingHorizontal: 20,
      borderRadius: 20,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    slotButtonActive: {
      backgroundColor: Colors.brand.accent,
      borderColor: Colors.brand.accent,
    },
    slotButtonFocused: { ...focusRing, backgroundColor: "rgba(0,230,168,0.24)", transform: [{ scale: 1.05 }] },
    slotButtonFocusedActive: { ...focusOnAccent, backgroundColor: Colors.brand.accent, transform: [{ scale: 1.05 }] },
    slotButtonText: { fontSize: 14, fontWeight: "700", color: Colors.text.secondary },
    slotButtonTextActive: { color: Colors.brand.onAccent },
    primaryButton: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      minHeight: Math.max(48, minTouchTarget),
      minWidth: isMobile ? 200 : 220,
      paddingHorizontal: 24,
      borderRadius: 24,
      backgroundColor: Colors.brand.accent,
      borderWidth: 1,
      borderColor: Colors.brand.accent,
    },
    primaryButtonFocused: { ...focusOnAccent, transform: [{ scale: 1.04 }] },
    primaryButtonText: { fontSize: 16, fontWeight: "800", color: Colors.brand.onAccent },
    emptyHint: {
      fontSize: 12,
      color: Colors.text.tertiary,
      textAlign: "center",
      marginTop: spacing * 1.2,
    },

    // 频道列表弹层
    modalBackdrop: {
      flex: 1,
      flexDirection: "row",
      justifyContent: isMobile ? "center" : "flex-end",
      alignItems: isMobile ? "flex-end" : "stretch",
      backgroundColor: "rgba(0,0,0,0.72)",
    },
    modalPanel: {
      width: panelWidth,
      height: isMobile ? "80%" : "100%",
      backgroundColor: Colors.surface.base,
      borderTopLeftRadius: isMobile ? 18 : 0,
      borderTopRightRadius: isMobile ? 18 : 0,
      borderLeftWidth: isMobile ? 0 : 1,
      borderTopWidth: isMobile ? 1 : 0,
      borderColor: Colors.surface.border,
      paddingHorizontal: spacing,
      paddingTop: isMobile ? spacing : spacing * 1.2,
      paddingBottom: spacing,
    },
    modalHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      marginBottom: spacing * 0.75,
    },
    modalTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      flex: 1,
      minWidth: 0,
    },
    modalTitle: {
      color: Colors.text.primary,
      fontSize: isMobile ? 22 : 24,
      fontWeight: "800",
    },
    modalCount: {
      color: Colors.text.tertiary,
      fontSize: 12,
      marginLeft: 2,
    },
    modalClose: {
      width: Math.max(36, Math.round(minTouchTarget * 0.8)),
      height: Math.max(36, Math.round(minTouchTarget * 0.8)),
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    modalCloseFocused: { ...focusRing, backgroundColor: "rgba(0,230,168,0.24)", transform: [{ scale: 1.05 }] },

    groupBar: {
      flexGrow: 0,
      marginBottom: spacing * 0.75,
    },
    groupBarContent: {
      alignItems: "center",
      gap: 8,
      paddingVertical: 3,
    },
    channelChip: {
      paddingHorizontal: 14,
      minHeight: Math.max(36, Math.round(minTouchTarget * 0.78)),
      borderRadius: 18,
      justifyContent: "center",
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      maxWidth: 200,
    },
    channelChipActive: {
      backgroundColor: Colors.brand.accent,
      borderColor: Colors.brand.accent,
    },
    chipFocused: { ...focusRing, backgroundColor: "rgba(0,230,168,0.24)", transform: [{ scale: 1.05 }] },
    chipFocusedActive: { ...focusOnAccent, backgroundColor: Colors.brand.accent, transform: [{ scale: 1.05 }] },
    channelChipText: {
      fontSize: isMobile ? 13 : 14,
      fontWeight: "600",
      color: Colors.text.secondary,
    },
    channelChipTextActive: {
      color: Colors.brand.onAccent,
      fontWeight: "800",
    },

    channelListWrap: {
      flex: 1,
      minHeight: 0,
    },
    modalLoading: {
      marginTop: spacing * 2,
    },
    channelListContent: {
      paddingBottom: spacing * 2,
      gap: 6,
    },
    channelItem: {
      minHeight: Math.max(42, Math.round(minTouchTarget * 0.9)),
      paddingHorizontal: 14,
      borderRadius: 12,
      justifyContent: "center",
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    channelItemActive: {
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.10)",
    },
    channelItemFocused: { ...focusRing, backgroundColor: "rgba(0,230,168,0.24)", transform: [{ scale: 1.02 }] },
    channelItemFocusedActive: { ...focusRing, backgroundColor: "rgba(0,230,168,0.20)", transform: [{ scale: 1.02 }] },
    channelRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    channelDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: Colors.text.disabled,
    },
    channelDotActive: {
      backgroundColor: Colors.brand.accent,
    },
    channelItemText: {
      flex: 1,
      fontSize: isMobile ? 15 : 15,
      fontWeight: "600",
      color: Colors.text.secondary,
    },
    channelItemTextActive: {
      color: Colors.text.primary,
      fontWeight: "800",
    },
    channelNow: {
      fontSize: 11,
      fontWeight: "800",
      color: Colors.brand.accent,
    },
  });
};
