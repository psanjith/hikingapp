import type { CapacitorConfig } from '@capacitor/cli';

/**
 * The native Android/iOS app: the same web app, built with
 * `vite build --mode native` into dist-native/ and shipped inside the app.
 * Only GPS changes (a plugin that keeps recording with the screen locked).
 */
const config: CapacitorConfig = {
  appId: 'io.github.psanjith.hikingapp',
  appName: 'Hike',
  webDir: 'dist-native',
  android: {
    // Needed by the background-geolocation plugin: without it, Android stops
    // delivering locations after about 5 minutes in the background.
    useLegacyBridge: true,
  },
};

export default config;
