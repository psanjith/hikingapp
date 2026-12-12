import { registerPlugin } from '@capacitor/core';
import type { Recorder } from '../recording/recorder';
import { elevationChange } from '../safety/hikingTime';
import type { TurnaroundMessage } from '../safety/turnaroundText';
import { platform } from './platform';

/** What the native side needs to draw the card (see ios/App/Shared/HikeActivityAttributes.swift). */
interface ActivityState {
  distanceMeters: number;
  climbMeters?: number;
  elapsedSeconds: number;
  paused: boolean;
  turnaround?: string;
  tone: string;
}

interface LiveActivityPlugin {
  start(options: ActivityState & { name: string }): Promise<{ started: boolean }>;
  update(options: ActivityState): Promise<void>;
  end(): Promise<void>;
}

const LiveActivity = registerPlugin<LiveActivityPlugin>('LiveActivity');

/**
 * Distance and the turnaround line change constantly; iOS limits how often a
 * Live Activity may update, and the clock counts by itself, so refresh at
 * most this often (state changes, like pausing, go through straight away).
 */
const MIN_UPDATE_MS = 20_000;

/**
 * iPhone app only: shows the hike in progress on the lock screen and in the
 * Dynamic Island (a Live Activity), like a song playing in Spotify, so the
 * hiker can check distance, time and when to turn around without unlocking.
 */
export class HikeLiveActivity {
  private active = false;
  private starting = false;
  private lastState: string | null = null;
  private lastSentAt = 0;
  private turnaround: TurnaroundMessage | null = null;
  private timer: number | undefined;

  constructor(private readonly recorder: Recorder) {
    if (platform !== 'ios') return;
    recorder.subscribe(() => this.sync());
  }

  /** The turnaround line from the daylight coach (or null when there's none). */
  setTurnaround(message: TurnaroundMessage | null): void {
    const changedTone = message?.tone !== this.turnaround?.tone;
    this.turnaround = message;
    if (changedTone) this.sync(true); // Turning amber or red is worth showing now.
  }

  private sync(urgent = false): void {
    if (platform !== 'ios') return;
    const state = this.recorder.state;
    if (state === 'idle') {
      window.clearTimeout(this.timer);
      if (this.active) void LiveActivity.end().catch(() => {});
      this.active = false;
      this.lastState = null;
      return;
    }
    if (!this.active) {
      void this.start();
      return;
    }
    const stateChanged = state !== this.lastState;
    const due = Date.now() - this.lastSentAt >= MIN_UPDATE_MS;
    if (stateChanged || urgent || due) {
      this.send();
    } else {
      // Make sure the latest numbers go out once the wait is over.
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.send(), MIN_UPDATE_MS - (Date.now() - this.lastSentAt));
    }
  }

  private async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const { started } = await LiveActivity.start({ name: this.recorder.current?.name ?? 'Hike', ...this.snapshot() });
      this.active = started;
      this.lastState = this.recorder.state;
      this.lastSentAt = Date.now();
    } catch {
      this.active = false; // Live Activities turned off, or not supported: the app works without.
    } finally {
      this.starting = false;
    }
  }

  private send(): void {
    if (!this.active || this.recorder.state === 'idle') return;
    window.clearTimeout(this.timer);
    this.lastState = this.recorder.state;
    this.lastSentAt = Date.now();
    void LiveActivity.update(this.snapshot()).catch(() => {});
  }

  private snapshot(): ActivityState {
    const hike = this.recorder.current;
    const climb = elevationChange(this.recorder.path);
    return {
      distanceMeters: hike?.distanceMeters ?? 0,
      ...(climb ? { climbMeters: Math.round(climb.climb) } : {}),
      elapsedSeconds: this.recorder.elapsedMs() / 1000,
      paused: this.recorder.state === 'paused',
      ...(this.turnaround ? { turnaround: this.turnaround.text } : {}),
      tone: this.turnaround?.tone ?? 'good',
    };
  }
}
