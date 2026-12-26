import React, { useCallback, useRef, useState, useEffect } from "react";
import { View, StyleSheet, ScrollView, ActivityIndicator, TouchableOpacity, BackHandler } from "react-native";
import { ThemedText } from "@/components/ThemedText";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import { Colors } from "@/constants/Colors";

interface CustomScrollViewProps {
  data: any[];
  renderItem: ({ item, index }: { item: any; index: number }) => React.ReactNode;
  numColumns?: number;
  loading?: boolean;
  loadingMore?: boolean;
  error?: string | null;
  onEndReached?: () => void;
  loadMoreThreshold?: number;
  emptyMessage?: string;
  ListFooterComponent?: React.ComponentType<any> | React.ReactElement | null;
}

/**
 * 首页内容网格（v2.8.1 第十八轮重做）。
 *
 * 旧实现把卡片塞进固定 `cardWidth` 的格子，但 TV 端 VideoCard 自身还带着
 * 180px 的写死宽度与左右外边距 —— 5 列 160px 格子放 180px 卡片，卡片互相
 * 压住并在屏幕两侧被裁切。现在：
 *  - 每行用 flex gap 排布，卡片宽度严格等于响应式标尺推导出的 `cardWidth`；
 *  - 每行总宽 = `cardWidth × 列数 + 间距 × (列数 - 1)`，恰好落在可用宽度内；
 *  - 行与行之间用统一间距，不再依赖卡片自带 margin，视觉整齐不重叠；
 *  - 「回到顶部」按钮只在真正滚动后出现，不会再有透明按钮拦截点击。
 */
const CustomScrollView: React.FC<CustomScrollViewProps> = ({
  data,
  renderItem,
  numColumns,
  loading = false,
  loadingMore = false,
  error = null,
  onEndReached,
  loadMoreThreshold = 200,
  emptyMessage = "暂无内容",
  ListFooterComponent,
}) => {
  const scrollViewRef = useRef<ScrollView>(null);
  const [showScrollToTop, setShowScrollToTop] = useState(false);
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { deviceType, spacing, cardWidth } = responsiveConfig;

  const scrollToTop = useCallback(() => {
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
    setShowScrollToTop(false);
  }, []);

  // 电视端：按返回键时若已下滚，先回到顶部（不退出应用）
  useEffect(() => {
    if (deviceType !== "tv") return;
    const backHandler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (showScrollToTop) {
        scrollToTop();
        return true;
      }
      return false;
    });
    return () => backHandler.remove();
  }, [showScrollToTop, deviceType, scrollToTop]);

  const effectiveColumns = Math.max(1, numColumns || responsiveConfig.columns);

  const handleScroll = useCallback(
    ({ nativeEvent }: { nativeEvent: any }) => {
      const { layoutMeasurement, contentOffset, contentSize } = nativeEvent;
      const isCloseToBottom =
        layoutMeasurement.height + contentOffset.y >= contentSize.height - loadMoreThreshold;
      const shouldShow = contentOffset.y > 240;
      setShowScrollToTop((prev) => (prev === shouldShow ? prev : shouldShow));
      if (isCloseToBottom && !loadingMore && onEndReached) {
        onEndReached();
      }
    },
    [onEndReached, loadingMore, loadMoreThreshold],
  );

  const renderFooter = () => {
    if (ListFooterComponent) {
      if (React.isValidElement(ListFooterComponent)) return ListFooterComponent;
      if (typeof ListFooterComponent === "function") {
        const Component = ListFooterComponent as React.ComponentType<any>;
        return <Component />;
      }
      return null;
    }
    if (loadingMore) {
      return (
        <View style={styles.footerLoading}>
          <ActivityIndicator size="small" color={Colors.brand.accent} />
          <ThemedText style={styles.footerText}>正在加载更多…</ThemedText>
        </View>
      );
    }
    return null;
  };

  if (loading) {
    return (
      <View style={commonStyles.center}>
        <ActivityIndicator size="large" color={Colors.brand.accent} />
        <ThemedText style={styles.stateText}>正在加载内容…</ThemedText>
      </View>
    );
  }

  if (error) {
    return (
      <View style={commonStyles.center}>
        <ThemedText type="subtitle" style={[styles.stateText, { padding: spacing }]}>
          {error}
        </ThemedText>
      </View>
    );
  }

  if (data.length === 0) {
    return (
      <View style={commonStyles.center}>
        <ThemedText style={styles.stateText}>{emptyMessage}</ThemedText>
      </View>
    );
  }

  const rows: any[][] = [];
  for (let i = 0; i < data.length; i += effectiveColumns) {
    rows.push(data.slice(i, i + effectiveColumns));
  }

  return (
    <View style={styles.root}>
      <ScrollView
        ref={scrollViewRef}
        contentContainerStyle={[
          styles.listContent,
          { paddingHorizontal: spacing, paddingBottom: spacing * 2 + (deviceType === "tv" ? 24 : 12) },
        ]}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={deviceType !== "tv"}
      >
        {rows.map((row, rowIndex) => (
          <View
            key={`row-${rowIndex}`}
            style={[styles.row, { columnGap: spacing, marginBottom: spacing }]}
          >
            {row.map((item, itemIndex) => {
              const actualIndex = rowIndex * effectiveColumns + itemIndex;
              return (
                <View key={actualIndex} style={{ width: cardWidth }}>
                  {renderItem({ item, index: actualIndex })}
                </View>
              );
            })}
          </View>
        ))}
        {renderFooter()}
      </ScrollView>
      {deviceType !== "tv" && showScrollToTop && (
        <TouchableOpacity
          accessibilityLabel="回到顶部"
          style={[styles.scrollToTopButton, { right: spacing, bottom: spacing * 2 }]}
          onPress={scrollToTop}
          activeOpacity={0.8}
        >
          <ThemedText style={styles.scrollToTopText}>↑</ThemedText>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    paddingTop: 4,
  },
  row: {
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "flex-start",
  },
  stateText: {
    color: Colors.text.secondary,
    marginTop: 12,
    textAlign: "center",
  },
  footerLoading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 20,
  },
  footerText: {
    fontSize: 13,
    color: Colors.text.tertiary,
  },
  scrollToTopButton: {
    position: "absolute",
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(21,27,36,0.92)",
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  scrollToTopText: {
    fontSize: 18,
    fontWeight: "700",
    color: Colors.brand.accent,
  },
});

export default CustomScrollView;
