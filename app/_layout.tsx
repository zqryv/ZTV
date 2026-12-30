import { DarkTheme, DefaultTheme, ThemeProvider } from "@react-navigation/native";
import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef } from "react";
import { Platform, View, StyleSheet } from "react-native";
import Toast from "react-native-toast-message";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useSettingsStore } from "@/stores/settingsStore";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import LoginModal from "@/components/LoginModal";
import useAuthStore from "@/stores/authStore";
import { useUpdateStore, initUpdateStore, startAutoUpdateLoop, stopAutoUpdateLoop } from "@/stores/updateStore";
import { UpdateModal } from "@/components/UpdateModal";
import { UPDATE_CONFIG } from "@/constants/UpdateConfig";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useAudioLifecycle } from "@/hooks/useAudioLifecycle";
import { DeviceUtils } from "@/utils/DeviceUtils";
import Logger from '@/utils/Logger';
import { registerVideoCacheServiceWorker } from '@/utils/registerVideoCacheServiceWorker';

const logger = Logger.withTag('RootLayout');

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = "dark";
  const [loaded, error] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf"),
  });
  const { loadSettings, remoteInputEnabled, apiBaseUrl } = useSettingsStore();
  const { startServer, stopServer } = useRemoteControlStore();
  const { checkLoginStatus } = useAuthStore();
  const { checkForUpdate, lastCheckTime, initialized, autoCheckEnabled } = useUpdateStore();
  const responsiveConfig = useResponsiveLayout();
  const autoCheckedRef = useRef(false);

  // 全局音频生命周期：应用退后台 / 硬件返回时停止播放并释放资源
  useAudioLifecycle();

  useEffect(() => {
    const initializeApp = async () => {
      await loadSettings();
    };
    initializeApp();
    initUpdateStore(); // 初始化更新存储
    void registerVideoCacheServiceWorker(); // Web 端启用 HLS 分片缓存
  }, [loadSettings]);

  useEffect(() => {
    if (apiBaseUrl) {
      checkLoginStatus(apiBaseUrl);
    }
  }, [apiBaseUrl, checkLoginStatus]);

  useEffect(() => {
    if (loaded || error) {
      SplashScreen.hideAsync();
      if (error) {
        logger.warn(`Error in loading fonts: ${error}`);
      }
    }
  }, [loaded, error]);

  // 检查更新：Android / 兼容 Android 的鸿蒙设备静默检查，其余平台在设置页手动检查
  // v2.8.1：自动检查改为「用户开关 + 平台能力」双条件，开关状态来自 updateStore
  // （设置页可改、AsyncStorage 持久化），常量 AUTO_CHECK 只作为缺省值。
  useEffect(() => {
    const canAutoCheck =
      Platform.OS === 'android' ||
      DeviceUtils.isHarmonyOSAndroid() ||
      (Platform.OS as string) === 'harmony' ||
      (Platform.OS as string) === 'ohos';
    if (!loaded || !initialized || !autoCheckEnabled || !canAutoCheck || autoCheckedRef.current) {
      // 用户关掉自动检查：确保常驻定时器也停掉，不再后台发请求
      if (initialized && !autoCheckEnabled) stopAutoUpdateLoop();
      return;
    }

    const shouldCheck = Date.now() - lastCheckTime > UPDATE_CONFIG.CHECK_INTERVAL;
    if (shouldCheck) {
      autoCheckedRef.current = true;
      checkForUpdate(true); // 静默检查，不打断用户
    }
    // v2.8.1：常驻定时器 + 回前台补检，避免电视长期不关机时永远不再检查
    startAutoUpdateLoop();
  }, [loaded, initialized, autoCheckEnabled, lastCheckTime, checkForUpdate]);

  useEffect(() => {
    // 只有在非手机端才启动远程控制服务器
    if (remoteInputEnabled && responsiveConfig.deviceType !== "mobile") {
      startServer();
    } else {
      stopServer();
    }
  }, [remoteInputEnabled, startServer, stopServer, responsiveConfig.deviceType]);

  if (!loaded && !error) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <ThemeProvider value={colorScheme === "dark" ? DarkTheme : DefaultTheme}>
        <View style={styles.container}>
          <Stack>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="detail" options={{ headerShown: false }} />
            {Platform.OS !== "web" && <Stack.Screen name="play" options={{ headerShown: false }} />}
            <Stack.Screen name="search" options={{ headerShown: false }} />
            <Stack.Screen name="live" options={{ headerShown: false }} />
            <Stack.Screen name="music" options={{ headerShown: false }} />
            <Stack.Screen name="radio" options={{ headerShown: false }} />
            <Stack.Screen name="settings" options={{ headerShown: false }} />
            <Stack.Screen name="update" options={{ headerShown: false }} />
            <Stack.Screen name="favorites" options={{ headerShown: false }} />
            <Stack.Screen name="+not-found" />
          </Stack>
        </View>
        <Toast />
        <LoginModal />
        <UpdateModal />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
