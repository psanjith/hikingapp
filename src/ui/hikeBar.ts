import type { BatteryStatus } from '../device/battery';
import { isNativeApp } from '../device/platform';
import type { Recorder } from '../recording/recorder';
import { elevationChange } from '../safety/hikingTime';
import type { TurnaroundMessage } from '../safety/turnaroundText';
import { type DaylightArcData, drawDaylightArc } from './daylightArc';
import { formatDuration } from './format';

/** Below this, the battery reading turns red. */
const LOW_BATTERY = 0.2;

const PAUSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5.5" width="3.4" height="13" rx="1.3" fill="currentColor"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1.3" fill="currentColor"/></svg>';
const RESUME_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.8v12.4l10-6.2-10-6.2Z" fill="currentColor"/></svg>';

interface HikeBarActions {
  start(): void;
  finish(): void;
  more(): void;
}

/**
 * The bottom of the screen. When idle: the navigation bar with the orange
 * "start hike" diamond. While hiking: a card with live distance / time /
 * climb, the turnaround time drawn on the day's sun path, and Finish /
 * Pause / More.
 *
 * It also publishes the space it takes up as the CSS variable --bottom-ui, so
 * the locate button, map credits and toasts sit above it rather than underneath.
 */
export class HikeBar {
  private readonly nav: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly state: HTMLElement;
  private readonly distance: HTMLElement;
  private readonly time: HTMLElement;
  private readonly climbStat: HTMLElement;
  private readonly climb: HTMLElement;
  private readonly status: HTMLElement;
  private readonly daylight: HTMLElement;
  private readonly daylightText: HTMLElement;
  private readonly arc: SVGSVGElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly batteryStat: HTMLElement;
  private readonly battery: HTMLElement;
  private readonly batteryLabel: HTMLElement;
  private ticker: number | undefined;
  private shownState: string | null = null;

  constructor(
    dock: HTMLElement,
    private readonly recorder: Recorder,
    actions: HikeBarActions,
  ) {
    const find = <T extends Element>(selector: string) => dock.querySelector<T>(selector)!;
    this.nav = find('.nav-dock');
    this.bar = find('.hike-bar');
    this.state = find('.hike-state');
    this.distance = find('.hike-distance');
    this.time = find('.hike-time');
    this.climbStat = find('.hike-climb-stat');
    this.climb = find('.hike-climb');
    this.status = find('.hike-status');
    this.daylight = find('.hike-daylight');
    this.daylightText = find('.hike-daylight-text');
    this.arc = find<SVGSVGElement>('.daylight-arc');
    this.pauseButton = find('.hike-pause');
    this.batteryStat = find('.hike-battery-stat');
    this.battery = find('.hike-battery');
    this.batteryLabel = find('.hike-battery-label');

    find('.start-hike').addEventListener('click', () => actions.start());
    find('.hike-finish').addEventListener('click', () => actions.finish());
    find('.hike-more').addEventListener('click', () => actions.more());
    this.pauseButton.addEventListener('click', () => {
      if (recorder.state === 'recording') recorder.pause();
      else recorder.resume();
    });

    // The dock floats 12px above the screen edge (see .hike-dock in the CSS).
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--bottom-ui', `${dock.offsetHeight + 12}px`);
    }).observe(dock);

    recorder.subscribe(() => {
      this.render();
      this.renderClimb();
    });
    this.render();
  }

  setBattery({ level, charging }: BatteryStatus): void {
    this.batteryStat.hidden = false;
    this.battery.textContent = `${Math.round(level * 100)}%`;
    this.batteryLabel.textContent = charging ? 'charging' : 'battery';
    this.batteryStat.classList.toggle('is-low', level < LOW_BATTERY && !charging);
  }

  /** The turnaround line and the day's sun path, or null to hide them. */
  setDaylight(message: TurnaroundMessage | null, arc: DaylightArcData | null = null): void {
    this.daylight.hidden = message === null;
    if (!message) return;
    this.daylightText.textContent = message.text;
    this.daylight.dataset.tone = message.tone;
    this.arc.toggleAttribute('hidden', arc === null);
    if (arc) drawDaylightArc(this.arc, arc);
  }

  private render(): void {
    const state = this.recorder.state;
    this.nav.hidden = state !== 'idle';
    this.bar.hidden = state === 'idle';

    // Only tick the clock while it's actually counting.
    window.clearInterval(this.ticker);
    if (state === 'recording') this.ticker = window.setInterval(() => this.renderStats(), 1000);
    if (state === 'idle') return;

    this.renderStats();
    const recording = state === 'recording';
    this.bar.dataset.state = state;
    this.state.textContent = recording ? 'Recording' : 'Paused';
    // Swap the icon only when the state changes, so a tap isn't interrupted mid-press.
    if (this.shownState !== state) {
      this.shownState = state;
      this.pauseButton.innerHTML = recording ? PAUSE_ICON : RESUME_ICON;
      this.pauseButton.setAttribute('aria-label', recording ? 'Pause' : 'Resume');
    }
    this.status.textContent = !recording
      ? 'Map and location still work'
      : this.recorder.waitingForGps
        ? 'Waiting for a good GPS signal…'
        : isNativeApp
          ? 'You can lock your phone'
          : 'Keep this app open';
  }

  /** Climb so far, worked out when a point is saved (not every second). Hidden if the phone gives no altitude. */
  private renderClimb(): void {
    const change = this.recorder.state === 'idle' ? null : elevationChange(this.recorder.path);
    this.climbStat.hidden = change === null;
    if (change) this.climb.textContent = String(Math.round(change.climb));
  }

  private renderStats(): void {
    const hike = this.recorder.current;
    if (!hike) return;
    this.distance.textContent = (hike.distanceMeters / 1000).toFixed(2);
    this.time.textContent = formatDuration(this.recorder.elapsedMs());
  }
}
