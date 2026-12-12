import { Capacitor } from '@capacitor/core';

/**
 * True when running inside the native app (Capacitor on Android or iOS),
 * false in a browser or a Home Screen web app.
 *
 * The native app can keep recording with the screen locked, so a few
 * things change with it: no "keep this app open" warnings, no screen
 * wake lock, no "Add to Home Screen" step and no service worker.
 */
export const isNativeApp: boolean = Capacitor.isNativePlatform();

/** 'android', 'ios' or 'web'. */
export const platform = Capacitor.getPlatform() as 'android' | 'ios' | 'web';

/** Where to turn location back on, in plain words, for this platform. */
export const locationSettingsHelp: string | null =
  platform === 'android'
    ? "Open your phone's Settings → Apps → Hike → Permissions → Location, allow it, then reopen the app."
    : platform === 'ios'
      ? 'Open Settings → Hike → Location and choose “Always” (so recording works with the phone locked), then reopen the app.'
      : null;
