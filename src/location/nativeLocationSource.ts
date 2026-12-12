import type { BackgroundGeolocationPlugin, Location } from '@capacitor-community/background-geolocation';
import { registerPlugin } from '@capacitor/core';
import type { LocationErrorKind, LocationFix, LocationListener, LocationSource } from './types';

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation');

/** A LocationSource that can also keep running with the screen off. */
export interface BackgroundLocationSource extends LocationSource {
  /**
   * Turn background tracking on (while recording a hike) or off. On Android,
   * background tracking shows a permanent notification, which is required by
   * the system and also tells the hiker their hike is being recorded.
   */
  setBackground(on: boolean): void;
}

/**
 * LocationSource for the native app, using the background-geolocation plugin.
 *
 * The rest of the app (blue dot, recorder, turnaround alerts) only knows the
 * LocationSource interface, so swapping the browser's GPS for this one is the
 * only change needed for recording to carry on with the phone locked.
 *
 * Like the browser version, one underlying watcher serves every subscriber.
 * Switching between foreground and background starts the new watcher before
 * removing the old one, so there's never a moment with no GPS request.
 */
export function createNativeLocationSource(): BackgroundLocationSource {
  const listeners = new Set<LocationListener>();
  let lastFix: LocationFix | null = null;
  let background = false;
  /** Resolves to the current watcher's ID (the plugin's API is async). */
  let watcher: Promise<string> | null = null;

  function handle(location?: Location, error?: { code?: string }): void {
    if (error) {
      const kind: LocationErrorKind = error.code === 'NOT_AUTHORIZED' ? 'permission-denied' : 'unavailable';
      for (const listener of listeners) listener.onError?.(kind);
      return;
    }
    if (!location) return;
    const fix = toLocationFix(location);
    if (lastFix && fix.timestamp < lastFix.timestamp) return; // Never step back to an older reading.
    lastFix = fix;
    for (const listener of listeners) listener.onFix(fix);
  }

  function startWatcher(): void {
    const previous = watcher;
    watcher = BackgroundGeolocation.addWatcher(
      background
        ? {
            backgroundTitle: 'Recording your hike',
            backgroundMessage: 'Your location is saved while the screen is off. Tap to open the app.',
            distanceFilter: 0,
          }
        : { distanceFilter: 0 },
      handle,
    );
    if (previous) void previous.then((id) => BackgroundGeolocation.removeWatcher({ id }));
  }

  function stopWatcher(): void {
    const previous = watcher;
    watcher = null;
    if (previous) void previous.then((id) => BackgroundGeolocation.removeWatcher({ id }));
  }

  return {
    get lastFix() {
      return lastFix;
    },

    restart() {
      if (watcher) startWatcher();
    },

    setBackground(on) {
      if (on === background) return;
      background = on;
      if (watcher) startWatcher();
    },

    subscribe(listener) {
      listeners.add(listener);
      if (lastFix) listener.onFix(lastFix);
      if (!watcher) startWatcher();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopWatcher();
      };
    },
  };
}

function toLocationFix(location: Location): LocationFix {
  return {
    lat: location.latitude,
    lon: location.longitude,
    accuracy: location.accuracy,
    altitude: location.altitude,
    heading: location.bearing,
    speed: location.speed,
    timestamp: location.time ?? Date.now(),
  };
}
