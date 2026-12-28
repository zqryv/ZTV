import React, { useState, useEffect, useRef } from "react";
import { View, StyleSheet, Alert, Keyboard } from "react-native";
import { useRouter } from "expo-router";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ThemedText } from "@/components/ThemedText";
import { ThemedView } from "@/components/ThemedView";
import { StyledButton } from "@/components/StyledButton";
import { useThemeColor } from "@/hooks/useThemeColor";
import { Colors } from "@/constants/Colors";
import { useSettingsStore } from "@/stores/settingsStore";
// import useAuthStore from "@/stores/authStore";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { APIConfigSection } from "@/components/settings/APIConfigSection";
import { TVSourcesSection, TVSourcesSectionRef } from "@/components/settings/TVSourcesSection";
import { RemoteInputSection } from "@/components/settings/RemoteInputSection";
import { DeviceInfoSection } from "@/components/settings/DeviceInfoSection";
import { UpdateSection } from "@/components/settings/UpdateSection";
import { VideoCacheSection } from "@/components/settings/VideoCacheSection";
// import { VideoSourceSection } from "@/components/settings/VideoSourceSection";
import Toast from "react-native-toast-message";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { DeviceUtils } from "@/utils/DeviceUtils";
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';

type SectionItem = {
  component: React.ReactElement;
  key: string;
};

/** 过滤掉 false/undefined，帮 TypeScript 推断出真正的数组元素类型 */
function isSectionItem(
  item: false | undefined | SectionItem
): item is SectionItem {
  return !!item;
}

export default function SettingsScreen() {
  const { loadSettings, saveSettings, setApiBaseUrl } = useSettingsStore();
  const { lastMessage, targetPage, clearMessage } = useRemoteControlStore();
  const backgroundColor = useThemeColor({}, "background");
  const insets = useSafeAreaInsets();

  // 响应式布局配置
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { deviceType, spacing } = responsiveConfig;

  const router = useRouter();
  const [hasChanges, setHasChanges] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // 与 OrionTV 最新版一致：TV 端保留 section 级上下导航与保存按钮焦点锚点，
  // Web / 手机端仍由焦点引擎单轨处理，避免双轨冲突。
  const [currentFocusIndex, setCurrentFocusIndex] = useState(0);
  const [currentSection, setCurrentSection] = useState<string | null>(null);

  const saveButtonRef = useRef<any>(null);
  const apiSectionRef = useRef<any>(null);
  const tvSourcesSectionRef = useRef<TVSourcesSectionRef>(null);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // 监听设置 store 中所有可保存字段的变化（含遥控器远程输入、直播源增删改绑定与各设置区直接写入），
  // 保证「有未保存更改」提示不依赖某个 Section 是否调用了 onChanged。
  useEffect(() => {
    const unsubscribe = useSettingsStore.subscribe((state, prev) => {
      if (
        state.apiBaseUrl !== prev.apiBaseUrl ||
        state.m3uUrl !== prev.m3uUrl ||
        state.remoteInputEnabled !== prev.remoteInputEnabled ||
        state.videoSource !== prev.videoSource ||
        state.liveSources !== prev.liveSources ||
        state.liveBindings !== prev.liveBindings
      ) {
        setHasChanges(true);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (lastMessage && !targetPage) {
      const realMessage = lastMessage.split("_")[0];
      handleRemoteInput(realMessage);
      clearMessage(); // Clear the message after processing
      markAsChanged();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessage, targetPage]);

  const handleRemoteInput = (message: string) => {
    // Handle remote input based on currently focused section
    if (currentSection === "api" && apiSectionRef.current) {
      // API Config Section
      setApiBaseUrl(message);
    } else if (currentSection === "tvsources" && tvSourcesSectionRef.current) {
      // TV Sources Section：远程输入写入当前 M3U 地址框
      tvSourcesSectionRef.current.setInputValue(message);
    }
  };

  /**
   * 统一保存（对齐 OrionTV v1.3.14 的 handleSave，并覆盖 ZTV 扩展配置）：
   * 1) 先提交视频源表单中尚未入库的草稿，避免用户输入后点底部保存却静默丢失；
   * 2) 再调用 saveSettings 一次性落盘并生效基础设置、直播源与绑定、视频缓存、自动检查；
   * 3) 写后校验通过才提示「保存成功」。
   */
  const handleSave = async () => {
    if (isLoading) return;
    Keyboard.dismiss();
    setIsLoading(true);
    try {
      const draft = await tvSourcesSectionRef.current?.commitDraft();
      if (draft && !draft.ok) {
        Toast.show({ type: "error", text1: draft.error || "视频源草稿保存失败" });
        return;
      }
      await saveSettings();
      setHasChanges(false);
      Toast.show({
        type: "success",
        text1: "保存成功",
      });
    } catch (error) {
      Alert.alert("错误", error instanceof Error ? error.message : "保存设置失败");
    } finally {
      setIsLoading(false);
    }
  };

  const markAsChanged = () => {
    setHasChanges(true);
  };

  const rawSections = [
    deviceType !== "mobile" && {
      component: (
        <RemoteInputSection
          onChanged={markAsChanged}
          onFocus={() => {
            setCurrentFocusIndex(0);
            setCurrentSection("remote");
          }}
        />
      ),
      key: "remote",
    },
    {
      component: (
        <APIConfigSection
          ref={apiSectionRef}
          onChanged={markAsChanged}
          hideDescription={deviceType === "mobile"}
          onFocus={() => {
            setCurrentFocusIndex(1);
            setCurrentSection("api");
          }}
        />
      ),
      key: "api",
    },
    {
      component: (
        <TVSourcesSection
          ref={tvSourcesSectionRef}
          onChanged={markAsChanged}
          onFocus={() => {
            setCurrentFocusIndex(2);
            setCurrentSection("tvsources");
          }}
        />
      ),
      key: "tvsources",
    },
    {
      component: <VideoCacheSection />,
      key: "videocache",
    },
    {
      component: <UpdateSection onFocus={() => setCurrentFocusIndex(4)} />,
      key: "update",
    },
    {
      component: <DeviceInfoSection />,
      key: "device",
    },
  ] as const; // 把每个对象都当作字面量保留
  /** 这里得到的 sections 已经是 SectionItem[]（没有 false） */
  const sections: SectionItem[] = rawSections.filter(isSectionItem);


  /**
   * TV 遥控器处理（对齐 OrionTV 最新版）：
   * - 方向键上 / 下按 section 顺序推进焦点索引，抵达末尾时聚焦「保存设置」按钮；
   * - 仅在原生 TV 端启用，Web 方向键仍由焦点桥接单轨处理，不与双轨冲突；
   * - 输入过程中按返回先收起键盘，避免直接退出设置页造成输入丢失。
   */
  const handleTVEvent = React.useCallback(
    (event: any) => {
      if (event?.eventType === "back") {
        if (Keyboard.isVisible()) {
          Keyboard.dismiss();
          return;
        }
        if (typeof router.back === "function") router.back();
        return;
      }
      if (deviceType !== "tv") return;
      if (event?.eventType === "down") {
        const nextIndex = Math.min(currentFocusIndex + 1, sections.length);
        setCurrentFocusIndex(nextIndex);
        if (nextIndex === sections.length) {
          saveButtonRef.current?.focus();
        }
      } else if (event?.eventType === "up") {
        setCurrentFocusIndex(Math.max(currentFocusIndex - 1, 0));
      }
    },
    [currentFocusIndex, sections.length, deviceType, router]
  );

  useSafeTVEventHandler(handleTVEvent);

  // 动态样式
  const dynamicStyles = createResponsiveStyles(deviceType, spacing, insets);

  const renderSettingsContent = () => (
    // <KeyboardAvoidingView style={{ flex: 1, backgroundColor }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <KeyboardAwareScrollView
      enableOnAndroid={true}
      extraScrollHeight={20}
      keyboardOpeningTime={0}
      keyboardShouldPersistTaps="always"
      scrollEnabled={true}
      style={{ flex: 1, backgroundColor }}
    >

      <ThemedView style={[commonStyles.container, dynamicStyles.container]}>
        {deviceType === "tv" && (
          <View style={dynamicStyles.header}>
            <ThemedText style={dynamicStyles.title}>设置</ThemedText>
          </View>
        )}

        {/* <View style={dynamicStyles.scrollView}>
          <FlatList
            data={sections}
            renderItem={({ item }) => {
              if (item) {
                return item.component;
              }
              return null;
            }}
            keyExtractor={(item) => (item ? item.key : "default")}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={dynamicStyles.listContent}
          />
        </View> */}
        <View style={dynamicStyles.scrollView}>
          {sections.map(item => (
            // 必须把 key 放在最外层的 View 上
            <View key={item.key} style={dynamicStyles.itemWrapper}>
              {item.component}
            </View>
          ))}
        </View>

        <View style={dynamicStyles.footer}>
          {hasChanges && <ThemedText style={dynamicStyles.unsavedHint}>有未保存更改</ThemedText>}
          {/* 保存按钮始终可用且可被遥控器聚焦，不再因 hasChanges 未标记而表现为「保存功能缺失」 */}
          <StyledButton
            ref={saveButtonRef}
            testID="settings-save-button"
            text={isLoading ? "保存中..." : "保存设置"}
            onPress={handleSave}
            variant="primary"
            disabled={isLoading}
            style={[dynamicStyles.saveButton, isLoading && dynamicStyles.disabledButton]}
          />
        </View>
      </ThemedView>
    </KeyboardAwareScrollView>
    // </KeyboardAvoidingView>
  );

  // 根据设备类型决定是否包装在响应式导航中
  if (deviceType === "tv") {
    return renderSettingsContent();
  }

  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="设置" showBackButton />
      {renderSettingsContent()}
    </ResponsiveNavigation>
  );
}

const createResponsiveStyles = (deviceType: string, spacing: number, insets: any) => {
  const isMobile = deviceType === "mobile";
  const isTablet = deviceType === "tablet";
  const isTV = deviceType === "tv";
  const minTouchTarget = DeviceUtils.getMinTouchTargetSize();

  return StyleSheet.create({
    container: {
      flex: 1,
      padding: spacing,
      paddingTop: isTV ? spacing * 2 : isMobile ? insets.top + spacing : insets.top + spacing * 1.5,
    },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: spacing,
    },
    title: {
      fontSize: isMobile ? 24 : isTablet ? 28 : 32,
      fontWeight: "bold",
      paddingTop: spacing,
      color: "white",
    },
    scrollView: {
      flex: 1,
    },
    listContent: {
      paddingBottom: spacing,
    },
    footer: {
      paddingTop: spacing,
      alignItems: isMobile ? "center" : "flex-end",
      gap: 6,
    },
    unsavedHint: {
      fontSize: 12,
      color: Colors.dark.primary,
    },
    saveButton: {
      minHeight: isMobile ? minTouchTarget : isTablet ? 50 : 50,
      width: isMobile ? "100%" : isTablet ? 140 : 120,
      maxWidth: isMobile ? 280 : undefined,
    },
    disabledButton: {
      opacity: 0.5,
    },
    itemWrapper: {
      marginBottom: spacing,   // 这里的 spacing 来自 useResponsiveLayout()
    },
  });
};
