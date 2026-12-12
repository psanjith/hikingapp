import { LocalNotifications } from '@capacitor/local-notifications';
import { platform } from './platform';

/**
 * Android app only: ask for permission to show notifications (Android 13+),
 * so the "Recording your hike" notification appears while the screen is off.
 * (iPhones show a blue location indicator instead, without asking.)
 * Recording works without it; this just makes it visible. Failures are
 * ignored on purpose: nothing should stop a hike from starting.
 */
export async function requestNotificationPermission(): Promise<void> {
  if (platform !== 'android') return;
  try {
    const { display } = await LocalNotifications.checkPermissions();
    if (display !== 'granted') await LocalNotifications.requestPermissions();
  } catch {
    // Not available on this platform.
  }
}
