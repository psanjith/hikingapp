import type { LocationFix, LocationListener, LocationSource } from './types';

/**
 * How much we expect a hiker's velocity to change, as a standard deviation of
 * acceleration (m/s²). Walking, stopping and turning a corner are all well
 * within this; it decides how quickly the smoother believes a change of pace.
 */
const ACCELERATION_SD = 0.8;
/**
 * How far off a speed + direction reading from the GPS might be (m/s). Phones
 * measure this from the Doppler shift of the satellite signals, separately
 * from position, so it stays good even when the position is ±20 m.
 */
const VELOCITY_SD = 0.5;
/** Below this speed (m/s), the GPS direction is meaningless: treat it as standing still. */
const STANDING_SPEED = 0.3;
/** How unsure we are of the velocity at the start, before any evidence (m/s). */
const INITIAL_VELOCITY_SD = 1.5;
/** After this long with no readings, start again from the next one. */
const RESET_AFTER_MS = 5 * 60 * 1000;
/**
 * A reading this sharp (±m) that lands far outside what the filter expected
 * is real movement (cycling, a fast descent, GPS back after a tunnel), not
 * noise, so the estimate jumps to it instead of lagging behind.
 */
const SHARP_ACCURACY_M = 20;
/** "Far outside" = more than this many standard deviations of combined uncertainty. */
const SURPRISE_SIGMAS = 3;

const METRES_PER_DEGREE = 111_195;

/**
 * One direction (east or north) of the filter: a position and a velocity,
 * plus a 2×2 covariance saying how unsure we are of each and how the two
 * errors are linked.
 */
class Axis {
  position = 0;
  velocity = 0;
  /** Covariance entries: position variance, position–velocity, velocity variance. */
  pp = 0;
  pv = 0;
  vv = 0;

  reset(position: number, positionVariance: number, velocity: number, velocityVariance: number): void {
    this.position = position;
    this.velocity = velocity;
    this.pp = positionVariance;
    this.pv = 0;
    this.vv = velocityVariance;
  }

  /** Move the estimate forward `dt` seconds at the current velocity, growing the uncertainty. */
  predict(dt: number): void {
    this.position += this.velocity * dt;
    // Covariance through the motion model (constant velocity)…
    const pp = this.pp + 2 * dt * this.pv + dt * dt * this.vv;
    const pv = this.pv + dt * this.vv;
    const vv = this.vv;
    // …plus random acceleration ("white-noise acceleration" process noise).
    const q = ACCELERATION_SD ** 2;
    this.pp = pp + (q * dt ** 4) / 4;
    this.pv = pv + (q * dt ** 3) / 2;
    this.vv = vv + q * dt * dt;
  }

  /** Blend in a position reading with the given variance (m²). */
  observePosition(value: number, variance: number): void {
    const s = this.pp + variance;
    const kp = this.pp / s;
    const kv = this.pv / s;
    const innovation = value - this.position;
    this.position += kp * innovation;
    this.velocity += kv * innovation;
    const { pp, pv, vv } = this;
    this.pp = pp - kp * pp;
    this.pv = pv - kp * pv;
    this.vv = vv - kv * pv;
  }

  /** Blend in a velocity reading with the given variance (m²/s²). */
  observeVelocity(value: number, variance: number): void {
    const s = this.vv + variance;
    const kp = this.pv / s;
    const kv = this.vv / s;
    const innovation = value - this.velocity;
    this.position += kp * innovation;
    this.velocity += kv * innovation;
    const { pp, pv, vv } = this;
    this.pp = pp - kp * pv;
    this.pv = pv - kp * vv;
    this.vv = vv - kv * vv;
  }
}

/**
 * Smooths GPS positions with a Kalman filter that tracks where the hiker is
 * *and* how fast they're moving, in which direction.
 *
 * Every reading comes with an accuracy (how far off it might be). Instead of
 * jumping to each new reading, the filter predicts where the hiker should be
 * by now (last position + velocity × time), then blends in the reading
 * according to which is more trustworthy:
 *
 *   - a vague ±65 m reading barely moves the estimate,
 *   - a sharp ±5 m reading moves it almost all the way,
 *   - the phone's own speed and direction (measured separately, and
 *     accurately, from the satellites' Doppler shift) keep the velocity
 *     right even when positions are vague.
 *
 * Because it predicts movement, it doesn't trail behind a walking hiker or
 * cut corners. (The first version modelled the hiker as standing still and
 * lagged 4–13 m behind at walking pace with ±10–30 m GPS, even when the
 * readings were exactly right.) Standing still, it stays steady: noisy
 * positions only nudge the velocity a little, and when the phone reports
 * a speed of zero, that pins it at zero. A sharp
 * reading that's far from the prediction is taken as real movement and
 * followed immediately.
 */
export class PositionSmoother {
  private readonly east = new Axis();
  private readonly north = new Axis();
  /** Reference point for the local east/north metres; set by the first reading. */
  private originLat = 0;
  private originLon = 0;
  private metresPerDegreeLon = METRES_PER_DEGREE;
  private time = -1;

  update(fix: LocationFix): LocationFix {
    const variance = Math.max(1, fix.accuracy) ** 2;
    const elapsedMs = fix.timestamp - this.time;

    if (this.time < 0 || elapsedMs > RESET_AFTER_MS) {
      this.start(fix, variance);
    } else {
      const dt = Math.max(0, elapsedMs) / 1000;
      this.east.predict(dt);
      this.north.predict(dt);
      const [x, y] = this.toMetres(fix);
      if (this.isSurprising(x, y, fix.accuracy, variance)) {
        this.start(fix, variance);
      } else {
        this.east.observePosition(x, variance);
        this.north.observePosition(y, variance);
        const velocity = gpsVelocity(fix);
        if (velocity) {
          this.east.observeVelocity(velocity[0], VELOCITY_SD ** 2);
          this.north.observeVelocity(velocity[1], VELOCITY_SD ** 2);
        }
      }
    }
    this.time = Math.max(this.time, fix.timestamp);

    // Position is smoothed, but accuracy stays the GPS's own figure: the
    // filter's own estimate assumes errors are independent, which they aren't
    // indoors or near cliffs, and the app must never look more certain than it is.
    const lat = this.originLat + this.north.position / METRES_PER_DEGREE;
    const lon = this.originLon + this.east.position / this.metresPerDegreeLon;
    return { ...fix, lat, lon };
  }

  /** Start again from this reading: first reading, a long gap, or a sudden real jump. */
  private start(fix: LocationFix, variance: number): void {
    this.originLat = fix.lat;
    this.originLon = fix.lon;
    this.metresPerDegreeLon = METRES_PER_DEGREE * Math.cos((fix.lat * Math.PI) / 180);
    const velocity = gpsVelocity(fix);
    const velocityVariance = velocity ? VELOCITY_SD ** 2 : INITIAL_VELOCITY_SD ** 2;
    this.east.reset(0, variance, velocity?.[0] ?? 0, velocityVariance);
    this.north.reset(0, variance, velocity?.[1] ?? 0, velocityVariance);
  }

  private toMetres(fix: LocationFix): [number, number] {
    return [(fix.lon - this.originLon) * this.metresPerDegreeLon, (fix.lat - this.originLat) * METRES_PER_DEGREE];
  }

  private isSurprising(x: number, y: number, accuracy: number, variance: number): boolean {
    if (accuracy > SHARP_ACCURACY_M) return false;
    const gap = Math.hypot(x - this.east.position, y - this.north.position);
    const spread = Math.sqrt(Math.max(this.east.pp, this.north.pp) + variance);
    return gap > SURPRISE_SIGMAS * spread;
  }
}

/**
 * The phone's own velocity reading as [east, north] m/s, or null if it gave
 * none. Slower than a shuffle counts as standing still (a useful reading too:
 * it stops GPS noise from looking like movement).
 */
function gpsVelocity(fix: LocationFix): [number, number] | null {
  if (fix.speed === null || !Number.isFinite(fix.speed) || fix.speed < 0) return null;
  if (fix.speed < STANDING_SPEED) return [0, 0];
  if (fix.heading === null || !Number.isFinite(fix.heading)) return null;
  const radians = (fix.heading * Math.PI) / 180;
  return [fix.speed * Math.sin(radians), fix.speed * Math.cos(radians)];
}

/** Wraps a LocationSource so everything downstream gets smoothed positions. */
export function smoothLocationSource(source: LocationSource): LocationSource {
  const smoother = new PositionSmoother();
  const listeners = new Set<LocationListener>();
  let lastFix: LocationFix | null = null;
  let unsubscribe: (() => void) | null = null;

  const forward: LocationListener = {
    onFix(fix) {
      lastFix = smoother.update(fix);
      for (const listener of listeners) listener.onFix(lastFix);
    },
    onError(error) {
      for (const listener of listeners) listener.onError?.(error);
    },
  };

  return {
    get lastFix() {
      return lastFix;
    },
    restart: () => source.restart(),
    subscribe(listener) {
      listeners.add(listener);
      if (lastFix) listener.onFix(lastFix);
      unsubscribe ??= source.subscribe(forward);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unsubscribe?.();
          unsubscribe = null;
        }
      };
    },
  };
}
