import React, { useEffect, useCallback, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Animated,
  StatusBar,
  Platform,
  BackHandler,
  ToastAndroid,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { api } from "@/services/api";
import VideoCard from "@/components/VideoCard";
import { useFocusEffect, useRouter } from "expo-router";
import {
  Search,
  Settings,
  LogOut,
  Heart,
  Music2,
  Radio,
  Zap,
  RefreshCw,
  Tv,
  Mic2,
} from "lucide-react-native";
import useHomeStore, { RowItem, Category, isEntryCategory } from "@/stores/homeStore";
import useAuthStore from "@/stores/authStore";
import CustomScrollView from "@/components/CustomScrollView";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import { useApiConfig, getApiConfigErrorMessage } from "@/hooks/useApiConfig";
import { Colors } from "@/constants/Colors";
import { APP_DISPLAY_VERSION } from "@/constants/UpdateConfig";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { FocusablePressable } from "@/components/FocusablePressable";

const LOAD_MORE_THRESHOLD = 200;

interface QuickEntry {
  key: string;
  title: string;
  subtitle: string;
  Icon: React.ComponentType<any>;
  tint: string;
  onPress: () => void;
}

const FOCUS_RING = {
  borderWidth: 4,
  borderColor: "#9CFFE4",
  shadowColor: Colors.brand.accent,
  shadowOpacity: 1,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 0 },
  elevation: 12,
} as const;

const FOCUS_ON_ACCENT = {
  borderWidth: 4,
  borderColor: "#FFFFFF",
  shadowColor: "#FFFFFF",
  shadowOpacity: 0.95,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 0 },
  elevation: 12,
} as const;

export default function HomeScreen() {
  const router = useRouter();
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const insets = useSafeAreaInsets();

  // 响应式布局配置
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { deviceType, spacing } = responsiveConfig;
  const isTV = deviceType === "tv";
  const isMobile = deviceType === "mobile";
  const headerButtonSize = isTV ? 44 : isMobile ? 36 : 40;

  const {
    categories,
    selectedCategory,
    contentData,
    loading,
    loadingMore,
    error,
    fetchInitialData,
    loadMoreData,
    selectCategory,
    refreshPlayRecords,
    clearError,
  } = useHomeStore();
  const { isLoggedIn, logout } = useAuthStore();
  const apiConfigStatus = useApiConfig();

  useFocusEffect(
    useCallback(() => {
      refreshPlayRecords();
    }, [refreshPlayRecords])
  );

  // 双击返回退出逻辑（只限当前页面）
  const backPressTimeRef = useRef<number | null>(null);

  useFocusEffect(
    useCallback(() => {
      const handleBackPress = () => {
        const now = Date.now();

        // 如果还没按过返回键，或距离上次超过2秒
        if (!backPressTimeRef.current || now - backPressTimeRef.current > 2000) {
          backPressTimeRef.current = now;
          ToastAndroid.show("再按一次返回键退出", ToastAndroid.SHORT);
          return true; // 拦截返回事件，不退出
        }

        // 两次返回键间隔小于2秒，退出应用
        BackHandler.exitApp();
        return true;
      };

      // 仅限 Android 平台启用此功能
      if (Platform.OS === "android") {
        const backHandler = BackHandler.addEventListener("hardwareBackPress", handleBackPress);

        // 返回首页时重置状态
        return () => {
          backHandler.remove();
          backPressTimeRef.current = null;
        };
      }
    }, [])
  );

  // 统一的数据获取逻辑
  useEffect(() => {
    if (!selectedCategory) return;

    // 如果是容器分类且没有选择标签，设置默认标签
    if (selectedCategory.tags && !selectedCategory.tag) {
      const defaultTag = selectedCategory.tags[0];
      setSelectedTag(defaultTag);
      selectCategory({ ...selectedCategory, tag: defaultTag });
      return;
    }

    // 只有在API配置完成且分类有效时才获取数据
    if (apiConfigStatus.isConfigured && !apiConfigStatus.needsConfiguration) {
      // 对于有标签的分类，需要确保有标签才获取数据
      if (selectedCategory.tags && selectedCategory.tag) {
        fetchInitialData();
      }
      // 对于无标签的分类，直接获取数据
      else if (!selectedCategory.tags) {
        fetchInitialData();
      }
    }
  }, [
    selectedCategory,
    selectedCategory?.tag,
    apiConfigStatus.isConfigured,
    apiConfigStatus.needsConfiguration,
    fetchInitialData,
    selectCategory,
  ]);

  // 清除错误状态的逻辑
  useEffect(() => {
    if (apiConfigStatus.needsConfiguration && error) {
      clearError();
    }
  }, [apiConfigStatus.needsConfiguration, error, clearError]);

  useEffect(() => {
    if (!loading && contentData.length > 0) {
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }).start();
    } else if (loading) {
      fadeAnim.setValue(0);
    }
  }, [loading, contentData.length, fadeAnim]);

  const handleCategorySelect = (category: Category) => {
    // 功能入口：直接进入对应页面（TV / MUSIC 携带槽位参数）
    if (isEntryCategory(category)) {
      setSelectedTag(null);
      if (category.type === "live" && category.slot) {
        router.push({ pathname: "/live", params: { slot: category.slot } });
      } else if (category.type === "music") {
        router.push("/music");
      } else if (category.type === "radio") {
        router.push("/radio");
      }
      return;
    }
    setSelectedTag(null);
    selectCategory(category);
  };

  const handleTagSelect = (tag: string) => {
    setSelectedTag(tag);
    if (selectedCategory) {
      const categoryWithTag = { ...selectedCategory, tag: tag };
      selectCategory(categoryWithTag);
    }
  };

  /** 顶部四个功能入口：从分类里抽出来，做成一屏可见的大卡片，一步直达 */
  const quickEntries: QuickEntry[] = [
    {
      key: "tv",
      title: "电视",
      subtitle: "央视 · 卫视直播",
      Icon: Tv,
      tint: "rgba(0,230,168,0.18)",
      onPress: () => router.push({ pathname: "/live", params: { slot: "tv" } }),
    },
    {
      key: "mtv",
      title: "ok台",
      subtitle: "卡拉OK 点歌",
      Icon: Mic2,
      tint: "rgba(255,59,71,0.18)",
      onPress: () => router.push({ pathname: "/live", params: { slot: "mtv" } }),
    },
    {
      key: "music",
      title: "在线音乐",
      subtitle: "搜索 · 榜单 · 收藏",
      Icon: Music2,
      tint: "rgba(124,140,255,0.20)",
      onPress: () => router.push("/music"),
    },
    {
      key: "radio",
      title: "收音机",
      subtitle: "电台 · 音乐流",
      Icon: Radio,
      tint: "rgba(255,184,107,0.18)",
      onPress: () => router.push("/radio"),
    },
  ];

  /** 内容分类：剔除功能入口，入口已由上方大卡片承载，分类只保留点播内容 */
  const contentCategories = categories.filter((c) => !isEntryCategory(c));

  const renderContentItem = ({ item }: { item: RowItem; index: number }) => (
    <VideoCard
      id={item.id}
      source={item.source}
      title={item.title}
      poster={item.poster}
      year={item.year}
      rate={item.rate}
      progress={item.progress}
      playTime={item.play_time}
      episodeIndex={item.episodeIndex}
      sourceName={item.sourceName}
      totalEpisodes={item.totalEpisodes}
      api={api}
      onRecordDeleted={fetchInitialData}
    />
  );

  const renderFooter = () => {
    if (!loadingMore) return null;
    return <ActivityIndicator style={{ marginVertical: 20 }} size="large" color={Colors.brand.accent} />;
  };

  // 检查是否需要显示API配置提示
  const shouldShowApiConfig = apiConfigStatus.needsConfiguration && selectedCategory && !selectedCategory.tags;

  const renderHeaderAction = (
    label: string,
    onPress: () => void,
    icon: React.ReactNode,
    accent = false,
  ) => (
    <FocusablePressable
      key={label}
      style={[styles.roundButton, { width: headerButtonSize, height: headerButtonSize, borderRadius: headerButtonSize / 2 }]}
      focusStyle={accent ? styles.roundButtonFocusedActive : styles.roundButtonFocused}
      onPress={onPress}
      accessibilityLabel={label}
    >
      {icon}
    </FocusablePressable>
  );

  const pageHeader = (
    <ScreenHeader
      icon={<Zap size={isTV ? 22 : 18} color={Colors.brand.onAccent} fill={Colors.brand.onAccent} />}
      title="ZTV"
      subtitle={`影视 · 直播 · 音乐 · v${APP_DISPLAY_VERSION}`}
      style={{ paddingHorizontal: spacing }}
      right={
        <>
          {renderHeaderAction("搜索", () => router.push({ pathname: "/search" }), <Search size={isTV ? 21 : 19} color={Colors.text.secondary} />)}
          {!isMobile
            ? renderHeaderAction("收藏", () => router.push("/favorites"), <Heart size={isTV ? 21 : 19} color={Colors.text.secondary} />)
            : null}
          {!isMobile
            ? renderHeaderAction("检查更新", () => router.push("/update"), <RefreshCw size={isTV ? 21 : 19} color={Colors.brand.accent} />)
            : null}
          {renderHeaderAction("设置", () => router.push("/settings"), <Settings size={isTV ? 21 : 19} color={Colors.text.secondary} />)}
          {isLoggedIn
            ? renderHeaderAction("退出登录", logout, <LogOut size={isTV ? 21 : 19} color={Colors.text.secondary} />)
            : null}
        </>
      }
    />
  );

  const content = (
    <ThemedView style={[commonStyles.container, styles.container, { paddingTop: insets.top + (isTV ? 16 : 12) }]}>
      {/* 状态栏 */}
      {isMobile && <StatusBar barStyle="light-content" />}

      {/* 统一页头：品牌 + 版本 + 精简快捷按钮 */}
      {pageHeader}

      {/* 四个功能入口卡片：一步直达 电视 / ok台 / 在线音乐 / 收音机 */}
      <View style={[styles.entryRow, { paddingHorizontal: spacing, gap: spacing * 0.75, marginBottom: spacing }]}>
        {quickEntries.map((entry) => {
          const { Icon } = entry;
          const compact = isMobile;
          return (
            <FocusablePressable
              key={entry.key}
              onPress={entry.onPress}
              style={[
                styles.entryCard,
                {
                  paddingHorizontal: compact ? spacing : spacing * 1.1,
                  paddingVertical: compact ? spacing * 0.9 : spacing * 1.1,
                  minHeight: isTV ? 82 : compact ? 62 : 70,
                  flexBasis: compact ? "48%" : 0,
                },
                { backgroundColor: Colors.surface.raised, borderColor: Colors.surface.border },
              ]}
              focusStyle={styles.entryCardFocused}
              accessibilityLabel={`${entry.title}入口`}
            >
              {({ focused }) => (
                <>
                  <View
                    style={[
                      styles.entryIcon,
                      {
                        width: isTV ? 44 : compact ? 34 : 38,
                        height: isTV ? 44 : compact ? 34 : 38,
                        borderRadius: 12,
                        backgroundColor: entry.tint,
                      },
                    ]}
                  >
                    <Icon size={isTV ? 23 : compact ? 18 : 20} color={Colors.brand.accent} />
                  </View>
                  <View style={styles.entryTextWrap}>
                    <ThemedText
                      style={[styles.entryTitle, { fontSize: isTV ? 19 : compact ? 15 : 16 }]}
                      numberOfLines={1}
                    >
                      {entry.title}
                    </ThemedText>
                    <ThemedText style={styles.entrySubtitle} numberOfLines={1}>
                      {entry.subtitle}
                    </ThemedText>
                  </View>
                  {focused ? (
                    <View style={styles.focusBadge}>
                      <ThemedText style={styles.focusBadgeText}>▶</ThemedText>
                    </View>
                  ) : null}
                </>
              )}
            </FocusablePressable>
          );
        })}
      </View>

      {/* 内容分类胶囊 */}
      <ThemedText style={[styles.sectionLabel, { paddingHorizontal: spacing }]}>内容分类</ThemedText>
      <View style={[styles.categoryContainer, { marginBottom: spacing * 0.5 }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.pillRow, { paddingHorizontal: spacing, gap: spacing * 0.5 }]}
        >
          {contentCategories.map((item) => {
            const isSelected = selectedCategory?.title === item.title;
            return (
              <FocusablePressable
                key={item.title}
                onPress={() => handleCategorySelect(item)}
                hasTVPreferredFocus={isSelected}
                style={[
                  styles.pill,
                  {
                    minHeight: isTV ? 44 : isMobile ? 38 : 40,
                    paddingHorizontal: isTV ? 20 : 16,
                  },
                  isSelected && styles.pillActive,
                ]}
                focusStyle={isSelected ? styles.pillFocusedActive : styles.pillFocused}
                accessibilityLabel={item.title}
              >
                {({ focused }) => (
                  <ThemedText
                    style={[
                      styles.pillText,
                      { fontSize: isTV ? 18 : isMobile ? 14 : 15 },
                      isSelected && styles.pillTextActive,
                      focused && !isSelected && styles.pillTextFocused,
                    ]}
                  >
                    {item.title}
                  </ThemedText>
                )}
              </FocusablePressable>
            );
          })}
        </ScrollView>
      </View>

      {/* 子分类标签 */}
      {selectedCategory && selectedCategory.tags && (
        <View style={[styles.categoryContainer, { marginBottom: spacing * 0.6 }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[styles.pillRow, { paddingHorizontal: spacing, gap: spacing * 0.5 }]}
          >
            {selectedCategory.tags.map((tag) => {
              const isSelected = selectedTag === tag;
              return (
                <FocusablePressable
                  key={tag}
                  onPress={() => handleTagSelect(tag)}
                  style={[
                    styles.tagPill,
                    { minHeight: isTV ? 38 : 34, paddingHorizontal: isTV ? 16 : 12 },
                    isSelected && styles.pillActive,
                  ]}
                  focusStyle={isSelected ? styles.pillFocusedActive : styles.pillFocused}
                  accessibilityLabel={tag}
                >
                  {({ focused }) => (
                    <ThemedText
                      style={[
                        styles.tagText,
                        { fontSize: isTV ? 15 : 13 },
                        isSelected && styles.pillTextActive,
                        focused && !isSelected && styles.pillTextFocused,
                      ]}
                    >
                      {tag}
                    </ThemedText>
                  )}
                </FocusablePressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* 内容网格 */}
      {shouldShowApiConfig ? (
        <View style={commonStyles.center}>
          <ThemedText type="subtitle" style={{ padding: spacing, textAlign: "center" }}>
            {getApiConfigErrorMessage(apiConfigStatus)}
          </ThemedText>
        </View>
      ) : apiConfigStatus.isValidating ? (
        <View style={commonStyles.center}>
          <ActivityIndicator size="large" color={Colors.brand.accent} />
          <ThemedText type="subtitle" style={{ padding: spacing, textAlign: "center" }}>
            正在验证服务器配置...
          </ThemedText>
        </View>
      ) : apiConfigStatus.error && !apiConfigStatus.isValid ? (
        <View style={commonStyles.center}>
          <ThemedText type="subtitle" style={{ padding: spacing, textAlign: "center" }}>
            {apiConfigStatus.error}
          </ThemedText>
        </View>
      ) : loading ? (
        <View style={commonStyles.center}>
          <ActivityIndicator size="large" color={Colors.brand.accent} />
        </View>
      ) : error ? (
        <View style={commonStyles.center}>
          <ThemedText type="subtitle" style={{ padding: spacing }}>
            {error}
          </ThemedText>
        </View>
      ) : (
        <Animated.View style={[styles.contentContainer, { opacity: fadeAnim }]}>
          <CustomScrollView
            data={contentData}
            renderItem={renderContentItem}
            loading={loading}
            loadingMore={loadingMore}
            error={error}
            onEndReached={loadMoreData}
            loadMoreThreshold={LOAD_MORE_THRESHOLD}
            emptyMessage={selectedCategory?.tags ? "请选择一个子分类" : "该分类下暂无内容"}
            ListFooterComponent={renderFooter}
          />
        </Animated.View>
      )}
    </ThemedView>
  );

  // 根据设备类型决定是否包装在响应式导航中
  if (deviceType === "tv") {
    return content;
  }

  return <ResponsiveNavigation>{content}</ResponsiveNavigation>;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    flex: 1,
  },
  roundButton: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  roundButtonFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.24)",
    transform: [{ scale: 1.06 }],
  },
  roundButtonFocusedActive: {
    ...FOCUS_ON_ACCENT,
    transform: [{ scale: 1.06 }],
  },
  entryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "stretch",
  },
  entryCard: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    minWidth: 0,
  },
  entryCardFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.20)",
    transform: [{ scale: 1.03 }],
  },
  entryIcon: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  entryTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  entryTitle: {
    fontWeight: "800",
    color: Colors.text.primary,
  },
  entrySubtitle: {
    fontSize: 11,
    color: Colors.text.tertiary,
    marginTop: 2,
  },
  focusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9,
    backgroundColor: "#9CFFE4",
    borderWidth: 1,
    borderColor: "#FFFFFF",
  },
  focusBadgeText: {
    fontSize: 10,
    fontWeight: "900",
    color: "#04140F",
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: Colors.text.tertiary,
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  categoryContainer: {
    flexGrow: 0,
  },
  pillRow: {
    alignItems: "center",
    paddingVertical: 3,
  },
  pill: {
    borderRadius: 22,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: Colors.surface.raised,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  tagPill: {
    borderRadius: 18,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: Colors.surface.raised,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  pillActive: {
    backgroundColor: Colors.brand.accent,
    borderColor: Colors.brand.accent,
  },
  pillFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.24)",
    transform: [{ scale: 1.05 }],
  },
  pillFocusedActive: {
    ...FOCUS_ON_ACCENT,
    backgroundColor: Colors.brand.accent,
    transform: [{ scale: 1.05 }],
  },
  pillText: {
    fontWeight: "600",
    color: Colors.text.secondary,
  },
  tagText: {
    fontWeight: "600",
    color: Colors.text.secondary,
  },
  pillTextActive: {
    color: Colors.brand.onAccent,
    fontWeight: "800",
  },
  pillTextFocused: {
    color: "#EFFFFA",
    fontWeight: "800",
  },
});
