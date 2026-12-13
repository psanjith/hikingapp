import type { LocationFix, LocationSource } from '../location/types';
import { LIVE_TAIL_MAX_M, RECORD_MAX_ACCURACY_M } from '../config';
import { distanceMeters, type LonLat } from '../map/geo';
import { elevationChange, type PathPoint } from '../safety/hikingTime';
import type { HikeStore } from './hikeStore';
import { filterFix, type FilterDecision, type FilterPoint } from './trackFilter';
import { groupSegments, trackPreview } from './trackPreview';
import type { Hike, HikePoint } from './types';

export type RecorderState = 'idle' | 'recording' | 'paused';

type SkipReason = Extract<FilterDecision, { action: 'skip' }>['reason'];

/** What the jitter filter did with this session's GPS readings (for the GPS details screen). */
export type FilterStats = { kept: number } & Record<SkipReason, number>;

const emptyStats = (): FilterStats => ({ kept: 0, inaccurate: 0, 'too-close': 0, 'out-of-order': 0 });

/** Only tell the hiker about failed saves once points have been waiting this long (retries usually fix it). */
const SAVE_WARNING_AFTER_MS = 60_000;
/** When finishing, how many times to try saving points that are still waiting. */
const FINAL_SAVE_ATTEMPTS = 3;

type Listener = () => void;

/**
 * Records a hike: start → (pause ⇄ resume)* → finish.
 *
 * - While recording, each GPS fix goes through the jitter filter; kept points
 *   are saved immediately (crash-safe) and added to the live track.
 * - Pausing only stops adding points. The map and blue dot carry on as normal.
 * - Resuming starts a new track segment, so the pause isn't drawn (or counted)
 *   as a straight line from where you stopped to where you started again.
 * - If the app is killed mid-hike, restore() brings the hike back, paused.
 *
 * It depends only on the LocationSource and HikeStore interfaces, so it runs
 * unchanged in tests (fake GPS, in-memory store) and, later, in a native app.
 */
export class Recorder {
  private hike: Hike | null = null;
  private lines: LonLat[][] = [];
  /** GPS altitude of each point in `lines` (null where the phone didn't give one). */
  private altitudes: (number | null)[][] = [];
  /** Last kept point of the current segment; null right after start/resume. */
  private lastKept: FilterPoint | null = null;
  private segment = 0;
  private segmentHasPoints = false;
  private stats = emptyStats();
  private stopListening: (() => void) | null = null;
  /** Saves run one after another, in the order points arrived. */
  private writes: Promise<void> = Promise.resolve();
  /**
   * Kept points not yet safely stored, oldest first. A save can fail (iOS
   * briefly suspends the database while the app is in the background), so
   * points wait here and go out with the next save instead of being lost.
   */
  private unsaved: HikePoint[] = [];
  /** When saves started failing (our clock), or null while they're working. */
  private failingSince: number | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly errorListeners = new Set<(error: unknown) => void>();

  constructor(
    private readonly store: HikeStore,
    private readonly location: LocationSource,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): RecorderState {
    if (!this.hike) return 'idle';
    return this.hike.status === 'recording' ? 'recording' : 'paused';
  }

  get current(): Readonly<Hike> | null {
    return this.hike;
  }

  /** The recorded track so far, one line per segment. */
  get track(): readonly LonLat[][] {
    return this.lines;
  }

  /**
   * The track as it should be drawn right now: the saved points, plus a "live
   * tail" from the last saved point to the latest GPS reading.
   *
   * Small movements aren't saved until they're clearly more than GPS wobble,
   * so without the tail the line lags several metres behind the blue dot and
   * looks broken. The tail is display only: it isn't saved or counted.
   */
  displayTrack(latest: LocationFix | null): readonly LonLat[][] {
    const last = this.lastKept;
    if (this.state !== 'recording' || !latest || !last || latest.accuracy > RECORD_MAX_ACCURACY_M) return this.lines;
    const here: LonLat = [latest.lon, latest.lat];
    if (distanceMeters([last.lon, last.lat], here) > LIVE_TAIL_MAX_M) return this.lines; // Don't bridge a real gap.
    return [...this.lines.slice(0, -1), [...this.lines[this.lines.length - 1], here]];
  }

  /** The hike so far as one path, in order, with altitudes (for daylight and time estimates). */
  get path(): PathPoint[] {
    return this.lines.flatMap((line, s) =>
      line.map(([lon, lat], i) => ({ lon, lat, ele: this.altitudes[s]?.[i] ?? null })),
    );
  }

  /** Whether the current segment is still waiting for its first good GPS reading. */
  get waitingForGps(): boolean {
    return this.state === 'recording' && !this.lastKept;
  }

  get filterStats(): Readonly<FilterStats> {
    return this.stats;
  }

  /** Time spent recording, not counting pauses. */
  elapsedMs(): number {
    if (!this.hike) return 0;
    const running = this.hike.activeSince === null ? 0 : this.now() - this.hike.activeSince;
    return this.hike.activeMs + Math.max(0, running);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called if saving to the phone fails (e.g. storage full). */
  onSaveError(listener: (error: unknown) => void): void {
    this.errorListeners.add(listener);
  }

  /**
   * Brings back a hike that was still in progress when the app closed (crash,
   * dead battery, iOS killing the app). It comes back paused: we can't know
   * where the hiker went in between, so they choose when to carry on.
   */
  async restore(): Promise<Readonly<Hike> | null> {
    if (this.hike) return null;
    const hike = await this.store.findUnfinished();
    if (!hike) return null;

    const points = await this.store.points(hike.id);
    this.lines = groupSegments(points);
    this.altitudes = groupSegments(points, (p) => p.altitude);
    this.segment = Math.max(0, this.lines.length - 1);
    this.segmentHasPoints = points.length > 0;
    this.lastKept = null;
    this.stats = emptyStats();

    // Count time up to the last saved point; after that, we don't know.
    if (hike.activeSince !== null) {
      hike.activeMs += Math.max(0, (hike.lastPointAt ?? hike.activeSince) - hike.activeSince);
      hike.activeSince = null;
    }
    hike.status = 'paused';
    this.hike = hike;
    this.unsaved = [];
    this.saveProgress();
    this.emit();
    return hike;
  }

  async start(name: string): Promise<void> {
    if (this.hike) return;
    const now = this.now();
    const hike: Hike = {
      id: crypto.randomUUID(),
      name,
      status: 'recording',
      startedAt: now,
      endedAt: null,
      distanceMeters: 0,
      pointCount: 0,
      segmentCount: 0,
      activeMs: 0,
      activeSince: now,
      lastPointAt: null,
    };
    await this.store.create(hike);
    this.hike = hike;
    this.lines = [];
    this.altitudes = [];
    this.segment = 0;
    this.segmentHasPoints = false;
    this.lastKept = null;
    this.stats = emptyStats();
    this.unsaved = [];
    this.failingSince = null;
    this.listen();
    this.emit();
  }

  pause(): void {
    const hike = this.hike;
    if (!hike || hike.status !== 'recording') return;
    hike.activeMs = this.elapsedMs();
    hike.activeSince = null;
    hike.status = 'paused';
    this.unlisten();
    this.saveProgress();
    this.emit();
  }

  resume(): void {
    const hike = this.hike;
    if (!hike || hike.status !== 'paused') return;
    hike.status = 'recording';
    hike.activeSince = this.now();
    this.startNewSegment();
    this.listen();
    this.saveProgress();
    this.emit();
  }

  /**
   * Ends the hike and saves it. A hike with fewer than two points has no
   * track to show, so it's deleted instead and null is returned.
   */
  async finish(): Promise<Readonly<Hike> | null> {
    const hike = this.hike;
    if (!hike) return null;
    hike.activeMs = this.elapsedMs();
    hike.activeSince = null;
    hike.status = 'finished';
    hike.endedAt = this.now();
    hike.preview = trackPreview(this.lines);
    const change = elevationChange(this.path);
    hike.climbMeters = change?.climb ?? null;
    hike.descentMeters = change?.descent ?? null;
    this.unlisten();

    await this.writes; // Let any queued saves land first.
    const keep = hike.pointCount >= 2;
    if (keep) await this.saveFinal(hike);
    else await this.store.remove(hike.id);

    this.hike = null;
    this.unsaved = [];
    this.lines = [];
    this.altitudes = [];
    this.lastKept = null;
    this.emit();
    return keep ? hike : null;
  }

  private handleFix(fix: LocationFix): void {
    const hike = this.hike;
    if (!hike || hike.status !== 'recording') return;

    const candidate: FilterPoint = { lat: fix.lat, lon: fix.lon, time: fix.timestamp, accuracy: fix.accuracy };
    const decision = filterFix(this.lastKept, candidate);
    if (decision.action === 'skip') {
      this.stats[decision.reason] += 1;
      return;
    }
    this.stats.kept += 1;
    if (decision.newSegment) this.startNewSegment();

    const point: HikePoint = {
      hikeId: hike.id,
      seq: hike.pointCount,
      segment: this.segment,
      lat: fix.lat,
      lon: fix.lon,
      time: fix.timestamp,
      accuracy: fix.accuracy,
      altitude: fix.altitude,
    };

    (this.lines[this.segment] ??= []).push([fix.lon, fix.lat]);
    (this.altitudes[this.segment] ??= []).push(fix.altitude);
    this.segmentHasPoints = true;
    this.lastKept = candidate;
    hike.pointCount += 1;
    hike.distanceMeters += decision.distance;
    hike.segmentCount = this.lines.length;
    // Our own clock, like activeSince, so crash recovery compares like with like.
    hike.lastPointAt = this.now();

    this.unsaved.push(point);
    this.saveProgress();
    this.emit();
  }

  private startNewSegment(): void {
    if (this.segmentHasPoints) {
      this.segment += 1;
      this.segmentHasPoints = false;
    }
    this.lastKept = null;
  }

  private listen(): void {
    this.stopListening ??= this.location.subscribe({ onFix: (fix) => this.handleFix(fix) });
  }

  private unlisten(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  /**
   * Queues a save of the hike's summary together with every point not yet
   * stored, in one transaction. If it fails, the points stay in `unsaved`
   * and go out with the next save (the next GPS point, a few seconds later),
   * so a brief failure loses nothing, and the stored summary never counts
   * points that aren't stored.
   *
   * (Saving each point once and moving on lost about a fifth of a real
   * hike's points on an iPhone with the screen locked.)
   */
  private saveProgress(): void {
    this.writes = this.writes.then(async () => {
      const hike = this.hike;
      if (!hike) return;
      // Taken when the save runs, so the summary and the points always match.
      const batch = [...this.unsaved];
      try {
        await this.store.appendPoints({ ...hike }, batch);
        this.unsaved.splice(0, batch.length);
        this.failingSince = null;
      } catch (error) {
        this.failingSince ??= this.now();
        if (this.now() - this.failingSince >= SAVE_WARNING_AFTER_MS) this.reportSaveError(error);
      }
    });
  }

  /** Finishing: a last few tries for points still waiting, a moment apart. */
  private async saveFinal(hike: Hike): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.store.appendPoints({ ...hike }, [...this.unsaved]);
        return;
      } catch (error) {
        if (attempt >= FINAL_SAVE_ATTEMPTS) return this.reportSaveError(error);
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    }
  }

  private reportSaveError(error: unknown): void {
    for (const listener of this.errorListeners) listener(error);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
