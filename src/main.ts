import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';

import type { VectorTileSource } from 'maplibre-gl';
import {
  BACKGROUND_WARNING_MS,
  BATTERY_REMINDER_MS,
  DEFAULT_VIEW,
  GPS_RECHECK_AFTER_MS,
  MIN_TRAVEL_HEADING_SPEED,
  STALE_FIX_MS,
} from './config';
import { watchBattery } from './device/battery';
import { Compass } from './device/compass';
import { InstallPrompt, isInstalled, requestPersistentStorage } from './device/install';
import { HikeLiveActivity } from './device/liveActivity';
import { requestNotificationPermission } from './device/notifications';
import { ScreenWakeLock } from './device/wakeLock';
import { HikeHistory } from './history/hikeHistory';
import { isNativeApp } from './device/platform';
import { createBrowserLocationSource } from './location/browserLocationSource';
import { FixWatchdog } from './location/fixWatchdog';
import { GpsDiagnostics } from './location/gpsDiagnostics';
import { createNativeLocationSource } from './location/nativeLocationSource';
import { smoothLocationSource } from './location/smoothing';
import type { LocationFix } from './location/types';
import { createMap } from './map/createMap';
import { fitMapTo } from './map/fitBounds';
import { boundsOfPoints } from './map/geo';
import { FollowUser } from './map/followUser';
import { RouteLayer } from './map/routeLayer';
import { TrackLayer } from './map/trackLayer';
import { UserLocationLayer } from './map/userLocationLayer';
import { createOpfsMapFileStore } from './maps/mapFileStore';
import { OfflineMaps } from './maps/offlineMaps';
import { tileUrl } from './maps/style';
import { TileRouter } from './maps/tileRouter';
import { createIndexedDbHikeStore } from './recording/hikeStore';
import { Recorder } from './recording/recorder';
import { distanceToRoute, OffRouteMonitor } from './routes/offRoute';
import { createIndexedDbRouteStore } from './routes/routeStore';
import { Routes } from './routes/routes';
import { BatteryWarnings } from './safety/batteryWarnings';
import { sunsetTime } from './safety/sun';
import { describeDaylightAtStart } from './safety/turnaroundText';
import { loadLastView, saveLastPosition } from './storage/lastPosition';
import { watchConnectivity } from './ui/connectivity';
import { formatDistance, formatDuration } from './ui/format';
import { GpsDetailsPanel } from './ui/gpsDetailsPanel';
import { GpsStatus } from './ui/gpsStatus';
import { DaylightCoach } from './ui/daylightCoach';
import { HikeBar } from './ui/hikeBar';
import { HikeViewer } from './ui/hikeViewer';
import { HistoryPanel } from './ui/historyPanel';
import { CompassPanel } from './ui/compassPanel';
import { COMPASS_ICON, LOCATE_ICON, MapButtonControl } from './ui/mapButtonControl';
import { MapsPanel } from './ui/mapsPanel';
import { MorePanel } from './ui/morePanel';
import { ReadyPanel } from './ui/readyPanel';
import { RecordIntro } from './ui/recordIntro';
import { RouteAlert } from './ui/routeAlert';
import { RoutesPanel } from './ui/routesPanel';
import { SharePanel } from './ui/sharePanel';
import { registerServiceWorker } from './ui/serviceWorker';
import { showToast } from './ui/toast';

// Lets the CSS show text that only applies to the web or the native app.
document.documentElement.classList.toggle('native', isNativeApp);

function requireElement<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id} in index.html`);
  return element as T;
}

// --- Map + offline regions -----------------------------------------------------

const tileRouter = new TileRouter();
const map = createMap(requireElement('map'), loadLastView() ?? DEFAULT_VIEW);

// MapLibre caches tiles it has already drawn, including empty ones from areas
// with no map yet. Changing the tile URL's version makes it ask again, e.g.
// right after a region finishes downloading or the internet comes back.
let tileVersion = 0;
function refreshTiles(): void {
  map.getSource<VectorTileSource>('protomaps')?.setTiles([tileUrl(++tileVersion)]);
}

const offlineMaps = new OfflineMaps(createOpfsMapFileStore(), tileRouter, refreshTiles);
// The panel asks for the position only when opened, long after startup.
const mapsPanel = new MapsPanel(requireElement<HTMLDialogElement>('maps-panel'), offlineMaps, () => location.lastFix);
window.addEventListener('online', refreshTiles);

const mapsReady = offlineMaps.init().then(refreshTiles);

// --- Imported GPX routes ---------------------------------------------------------

// Map layers are created in drawing order: imported route, then a past hike,
// then the hike being recorded, then (below) the blue dot on top of everything.
const routeLayer = new RouteLayer(map);
// Both in the accent orange: on the map, orange always means "your hike".
// They're never shown together (a past hike's card replaces the Start button).
const pastHikeLayer = new TrackLayer(map, 'past-hike', '#ff6b1f');
const trackLayer = new TrackLayer(map, 'recorded-track', '#ff6b1f');
const routeStore = createIndexedDbRouteStore();
const routes = new Routes(routeStore);
routes.subscribe(() => routeLayer.show(routes.active));
void routes.init();

// --- Live location -----------------------------------------------------------

// Smoothed, so a single bad reading doesn't throw the dot (or the recorded line) around.
// In the native app, GPS comes from a plugin that keeps working with the screen
// locked; in a browser, from the Geolocation API. Nothing else needs to know which.
const nativeLocation = isNativeApp ? createNativeLocationSource() : null;
const location = smoothLocationSource(nativeLocation ?? createBrowserLocationSource());
const userLocation = new UserLocationLayer(map);
const follow = new FollowUser(map);
const compass = new Compass();
compass.subscribe((heading) => userLocation.setHeading(heading));
compass.askOnFirstTap();

const routesPanel = new RoutesPanel(requireElement<HTMLDialogElement>('routes-panel'), routes, offlineMaps, {
  focus(route) {
    follow.stop();
    routeLayer.fitTo(route);
  },
  openMaps: () => mapsPanel.open(),
});
const installPrompt = new InstallPrompt();
const readyPanel = new ReadyPanel(requireElement<HTMLDialogElement>('ready-panel'), offlineMaps, installPrompt, compass, {
  openMaps: () => mapsPanel.open(),
  openRoutes: () => routesPanel.open(),
});
const gpsStatus = new GpsStatus(requireElement('gps-chip'), requireElement('gps-banner'));
const gpsDiagnostics = new GpsDiagnostics();

// The one map button at the bottom: "centre on me", just above the navigation bar.
const recenter = new MapButtonControl({
  label: 'Centre map on my location',
  icon: LOCATE_ICON,
  className: 'locate-btn',
  onClick() {
    // "Centre on me" is when someone wants to know which way they face.
    compass.askFromTap();
    follow.recenter(location.lastFix);
  },
});
map.addControl(recenter, 'bottom-right');
recenter.setActive(follow.isFollowing);
follow.onChange((following) => recenter.setActive(following));

// If readings stop arriving, first ask for a fresh one; only if that fails too,
// grey out the dot so nobody trusts a position that might be minutes old.
const watchdog = new FixWatchdog({
  recheckAfterMs: GPS_RECHECK_AFTER_MS,
  staleAfterMs: STALE_FIX_MS,
  onRecheck() {
    gpsDiagnostics.rechecks += 1;
    location.restart();
  },
  onStale() {
    const fix = location.lastFix;
    if (!fix) return;
    userLocation.update(fix, true);
    gpsStatus.showFix(fix, true);
  },
});
setInterval(() => watchdog.tick(Date.now()), 5_000);

// --- Off-route alert ----------------------------------------------------------------

const offRoute = new OffRouteMonitor();
let lastRouteCheck: { position: [number, number]; nearest: [number, number] } | null = null;
const routeAlert = new RouteAlert(requireElement('route-banner'), () => {
  // "Show me": zoom out until both you and the nearest point of the route are on screen.
  if (!lastRouteCheck) return;
  const bounds = boundsOfPoints([lastRouteCheck.position, lastRouteCheck.nearest]);
  if (!bounds) return;
  follow.stop();
  fitMapTo(map, bounds);
});

// Start fresh whenever a different route is shown (or it's hidden).
let monitoredRouteId: string | null = null;
routes.subscribe(() => {
  const id = routes.active?.id ?? null;
  if (id === monitoredRouteId) return;
  monitoredRouteId = id;
  offRoute.reset();
  routeAlert.hide();
});

function checkRoute(fix: LocationFix): void {
  const route = routes.active;
  const result = route && distanceToRoute([fix.lon, fix.lat], route.lines);
  if (!result) return;
  lastRouteCheck = { position: [fix.lon, fix.lat], nearest: result.nearest };

  const event = offRoute.update(result.meters, fix.accuracy, Date.now());
  if (event === 'went-off') {
    routeAlert.alert(result.meters);
  } else if (event === 'back-on') {
    routeAlert.hide();
    showToast('Back on your route.', { durationMs: 4_000 });
  } else if (offRoute.isOff) {
    routeAlert.update(result.meters);
  }
}

location.subscribe({
  onFix(fix: LocationFix) {
    // Use our own clock for staleness rather than fix.timestamp, which comes
    // from the device's GPS stack and isn't always in sync with Date.now().
    watchdog.fixReceived(Date.now());
    gpsDiagnostics.fix(fix, Date.now());
    // No compass (or not allowed)? Point the cone the way you're walking
    // instead, but only while actually moving: GPS has no idea which way a
    // standing person faces.
    if (!compass.isWorking) {
      const moving = fix.heading !== null && (fix.speed ?? 0) >= MIN_TRAVEL_HEADING_SPEED;
      userLocation.setHeading(moving ? fix.heading : null);
    }
    userLocation.update(fix);
    gpsStatus.showFix(fix, false);
    follow.handleFix(fix);
    readyPanel.setLocation('on');
    checkRoute(fix);
  },
  onError(kind) {
    gpsDiagnostics.error(kind, Date.now());
    gpsStatus.showError(kind);
    if (kind === 'permission-denied') readyPanel.setLocation('off');
  },
});

// --- Hike recording -------------------------------------------------------------

const hikeStore = createIndexedDbHikeStore();
const recorder = new Recorder(hikeStore, location);
const recordIntro = new RecordIntro(requireElement<HTMLDialogElement>('record-intro'));
const recordingWakeLock = new ScreenWakeLock();
const hikeBar = new HikeBar(requireElement('hike-dock'), recorder, {
  start() {
    // Asked here, during the tap: once the intro dialog is up, it would be too late (iOS rule).
    compass.askFromTap();
    // The "keep this app open" intro only applies to the web app.
    if (isNativeApp) void startHike();
    else recordIntro.beforeStarting(() => void startHike());
  },
  finish: () => void finishHike(),
  // Declared further down; only called on tap, long after startup.
  more: () => morePanel.open(),
});

const drawTrack = () => trackLayer.show(recorder.displayTrack(location.lastFix));
recorder.subscribe(drawTrack);

// Turnaround time: will you get back before dark?
// iPhone app: the hike on the lock screen and in the Dynamic Island.
const liveActivity = new HikeLiveActivity(recorder);
new DaylightCoach(
  recorder,
  routes,
  location,
  {
    setDaylight(message, arc) {
      hikeBar.setDaylight(message, arc);
      liveActivity.setTurnaround(message);
    },
  },
  requireElement('daylight-banner'),
);
// Every GPS reading, not just saved points, so the line keeps up with the blue dot.
location.subscribe({ onFix: drawTrack });

// Web app: keep the screen on only while actually recording, because browsers
// stop GPS when the screen locks. Native app: no need; instead, GPS keeps going
// in the background while recording. Either way, while paused the phone may
// sleep and save battery.
let lastRecorderState = recorder.state;
recorder.subscribe(() => {
  if (recorder.state === lastRecorderState) return;
  lastRecorderState = recorder.state;
  const recording = recorder.state === 'recording';
  if (nativeLocation) nativeLocation.setBackground(recording);
  else if (recording) void recordingWakeLock.acquire();
  else void recordingWakeLock.release();
});

/** "Morning hike", "Afternoon hike"…: the date is shown separately, so the name needn't repeat it. */
function defaultHikeName(start: Date): string {
  const hour = start.getHours();
  return hour < 12 ? 'Morning hike' : hour < 17 ? 'Afternoon hike' : 'Evening hike';
}

async function startHike(): Promise<void> {
  try {
    await recorder.start(defaultHikeName(new Date()));
  } catch {
    showToast("Couldn't start recording because this phone's storage isn't available.", { durationMs: 8_000 });
    return;
  }
  follow.recenter(location.lastFix);
  // A hike in progress is exactly what we don't want the browser to clear.
  void requestPersistentStorage();
  const fix = location.lastFix;
  const sunset = fix && sunsetTime(new Date(), fix.lat, fix.lon);
  // One message rather than a stack of them: daylight first, then the screen.
  const daylight = sunset ? `${describeDaylightAtStart(Date.now(), sunset)} ` : '';
  if (isNativeApp) {
    // Android 13+ asks before showing the "Recording your hike" notification.
    // Recording works either way; the notification just makes it visible.
    void requestNotificationPermission();
    showToast(`${daylight}You can lock your phone: your hike keeps recording.`, { durationMs: 10_000 });
    return;
  }
  const screenStaysOn = await recordingWakeLock.acquire();
  showToast(
    daylight +
      (screenStaysOn
        ? 'The screen will stay on. Keep this app open: phones stop GPS when the screen locks.'
        : 'Your screen may lock by itself, which stops GPS. Set Auto-Lock to Never (Settings → Display & Brightness) while you hike.'),
    { durationMs: 12_000 },
  );
}

async function finishHike(): Promise<void> {
  const hike = recorder.current;
  if (!hike) return;
  const summary = `${formatDistance(hike.distanceMeters)} · ${formatDuration(recorder.elapsedMs())}`;
  const question =
    hike.pointCount < 2
      ? 'Nothing has been recorded yet. Stop and discard this hike?'
      : `Finish and save this hike?\n\n${summary}`;
  if (!confirm(question)) return;
  const saved = await recorder.finish();
  if (!saved) {
    showToast('Hike discarded.', { durationMs: 4_000 });
    return;
  }
  await history.refresh();
  showToast(`Hike saved · ${summary}`, {
    actionLabel: 'Share',
    onAction: () => void sharePanel.open(saved),
    durationMs: 10_000,
  });
}

// --- Hike history ----------------------------------------------------------------

const history = new HikeHistory(hikeStore, routeStore, routes);
void history.refresh();
const hikeViewer = new HikeViewer(
  requireElement('hike-dock').querySelector<HTMLElement>('.hike-view')!,
  history,
  pastHikeLayer,
  (bounds) => {
    follow.stop();
    fitMapTo(map, bounds);
  },
  (hike) => void sharePanel.open(hike),
);
const sharePanel = new SharePanel(requireElement<HTMLDialogElement>('share-panel'), history);
const historyPanel = new HistoryPanel(requireElement<HTMLDialogElement>('history-panel'), history, (hike) => {
  void hikeViewer.show(hike);
});

// Bring back a hike that was in progress when the app was closed or crashed.
void recorder.restore().then((hike) => {
  if (!hike) return;
  showToast(
    `Your hike in progress was saved (${formatDistance(hike.distanceMeters)}). It's paused: tap Resume to keep recording.`,
    { durationMs: 15_000 },
  );
});

let lastSaveErrorAt = 0;
recorder.onSaveError(() => {
  if (Date.now() - lastSaveErrorAt < 60_000) return; // One warning a minute is enough.
  lastSaveErrorAt = Date.now();
  showToast("Part of your hike hasn't saved yet. The app keeps trying; if this keeps happening, your phone may be out of storage space.", {
    durationMs: 10_000,
  });
});

// --- Battery ------------------------------------------------------------------------

const batteryWarnings = new BatteryWarnings();
let batteryKnown = false;
void watchBattery((status) => {
  hikeBar.setBattery(status);
  const level = batteryWarnings.check(status);
  if (level === null) return;
  const advice =
    recorder.state === 'recording'
      ? 'Recording with the screen on uses a lot of power. Plug in a power bank, or think about turning back.'
      : 'Charge it before you head out.';
  showToast(`Battery at ${Math.round(status.level * 100)}%. ${advice}`, { durationMs: 15_000 });
}).then((supported) => {
  batteryKnown = supported;
});

// iPhones don't tell websites the battery level, so remind hikers to look
// themselves every couple of hours of recording.
let batteryRemindersGiven = 0;
recorder.subscribe(() => {
  if (recorder.state === 'idle') batteryRemindersGiven = 0;
});
setInterval(() => {
  if (batteryKnown || recorder.state !== 'recording') return;
  const due = Math.floor(recorder.elapsedMs() / BATTERY_REMINDER_MS);
  if (due <= batteryRemindersGiven) return;
  batteryRemindersGiven = due;
  showToast(
    `You've been recording for ${Math.round((due * BATTERY_REMINDER_MS) / 3_600_000)} hours. Check your battery: GPS with the screen on uses a lot of power.`,
    { durationMs: 15_000 },
  );
}, 60_000);

const gpsDetails = new GpsDetailsPanel(requireElement<HTMLDialogElement>('gps-panel'), gpsDiagnostics, recorder);
requireElement('gps-chip').addEventListener('click', () => gpsDetails.open());

// Browsers stop GPS while the app is in the background or the screen is locked.
// The recorder already avoids drawing a fake straight line across the gap; this
// tells the hiker why part of their track is missing.
let hiddenWhileRecordingAt: number | null = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    gpsDiagnostics.backgrounded += 1;
    // The native app keeps recording in the background, so there's no gap to explain.
    hiddenWhileRecordingAt = recorder.state === 'recording' && !isNativeApp ? Date.now() : null;
    return;
  }
  if (hiddenWhileRecordingAt === null) return;
  const awayMs = Date.now() - hiddenWhileRecordingAt;
  hiddenWhileRecordingAt = null;
  if (awayMs > BACKGROUND_WARNING_MS) {
    const minutes = Math.max(1, Math.round(awayMs / 60_000));
    showToast(
      `The app was in the background for ${minutes} min. Phones can stop GPS then, so part of your track may be missing. Keep this app open while recording.`,
      { durationMs: 12_000 },
    );
  }
});

// Remember the last position when the app is closed or backgrounded.
document.addEventListener('visibilitychange', () => {
  const fix = location.lastFix;
  if (document.visibilityState === 'hidden' && fix) saveLastPosition(fix.lon, fix.lat);
});

// --- First launch and reminders --------------------------------------------------------

const compassPanel = new CompassPanel(requireElement<HTMLDialogElement>('compass-panel'), compass, location);
map.addControl(
  new MapButtonControl({
    label: 'Compass',
    icon: COMPASS_ICON,
    onClick() {
      compass.askFromTap();
      compassPanel.open();
    },
  }),
  'top-right',
);

// --- Navigation -----------------------------------------------------------------------

const morePanel = new MorePanel(requireElement<HTMLDialogElement>('more-panel'), (target) => {
  if (target === 'maps') mapsPanel.open();
  else if (target === 'routes') routesPanel.open();
  else if (target === 'hikes') historyPanel.open();
  else if (target === 'gps') gpsDetails.open();
  else if (target === 'ready') readyPanel.open();
  else {
    // This tap still counts as one for iOS's compass permission.
    compass.askFromTap();
    compassPanel.open();
  }
});
const dock = requireElement('hike-dock');
const onTap = (selector: string, action: () => void) =>
  dock.querySelector(selector)!.addEventListener('click', action);
onTap('.nav-maps', () => mapsPanel.open());
onTap('.nav-routes', () => routesPanel.open());
onTap('.nav-hikes', () => historyPanel.open());
onTap('.nav-more', () => morePanel.open());

// Installed (Home Screen) apps can ask for persistent storage without a prompt.
if (isInstalled()) void requestPersistentStorage();

void mapsReady.then(() => {
  if (ReadyPanel.isFirstRun) {
    readyPanel.open();
  } else if (!offlineMaps.hasDownloadedRegions) {
    showToast('No offline map yet. Download one before your hike, in case you lose signal.', {
      actionLabel: 'Maps',
      onAction: () => mapsPanel.open(),
      durationMs: 15_000,
    });
  } else if (!isInstalled() && ReadyPanel.installTipDue()) {
    showToast('Tip: add this app to your Home Screen so your phone keeps your maps and hikes.', {
      actionLabel: 'How',
      onAction: () => readyPanel.open(),
      durationMs: 12_000,
    });
  }
});

// --- App shell -------------------------------------------------------------------

watchConnectivity(requireElement('offline-chip'));
// The native app ships its files inside the app, so it needs no service worker.
if (!isNativeApp) registerServiceWorker();
