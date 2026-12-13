import { beforeEach, describe, expect, it } from 'vitest';
import { FakeLocation, MemoryHikeStore } from '../test/fakes';
import { Recorder } from './recorder';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Recorder', () => {
  let gps: FakeLocation;
  let store: MemoryHikeStore;
  let clock: number;
  let recorder: Recorder;

  beforeEach(() => {
    gps = new FakeLocation();
    store = new MemoryHikeStore();
    clock = 1_000_000;
    recorder = new Recorder(store, gps, () => clock);
  });

  it('records filtered points and adds up the distance', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(2, 5); // Wobble: ignored.
    gps.emit(20, 15);
    gps.emit(40, 30);
    expect(recorder.track).toHaveLength(1);
    expect(recorder.track[0]).toHaveLength(3);
    expect(recorder.current!.distanceMeters).toBeCloseTo(40, 0);
  });

  it('saves every kept point as it arrives, not just at the end', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(20, 15);
    await flush();
    expect(store.pointList).toHaveLength(2);
    expect([...store.hikes.values()][0]).toMatchObject({ status: 'recording', pointCount: 2 });
  });

  it('stops recording while paused, but keeps time and distance', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(20, 15);
    clock += 60_000;
    recorder.pause();
    expect(gps.listening).toBe(false);

    gps.emit(500, 100); // Ignored: paused.
    clock += 600_000; // A 10-minute break doesn't count as hiking time.
    expect(recorder.track[0]).toHaveLength(2);
    expect(recorder.elapsedMs()).toBe(60_000);
  });

  it('starts a new segment on resume, without counting the gap', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(20, 15);
    recorder.pause();
    recorder.resume();
    gps.emit(300, 200); // Where they resumed, far from where they paused.
    gps.emit(320, 215);

    expect(recorder.track).toHaveLength(2);
    expect(recorder.current!.segmentCount).toBe(2);
    expect(recorder.current!.distanceMeters).toBeCloseTo(40, 0);
  });

  it('does not create empty segments when pausing before any GPS fix', async () => {
    await recorder.start('Test hike');
    recorder.pause();
    recorder.resume();
    gps.emit(0, 0);
    gps.emit(20, 15);
    expect(recorder.track).toHaveLength(1);
  });

  it('recovers a hike after the app is killed, paused, with time up to the last point', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    clock += 120_000;
    gps.emit(20, 120);
    await flush();
    // The app dies 5 minutes later; a new app instance starts.
    clock += 300_000;
    const reopened = new Recorder(store, new FakeLocation(), () => clock);
    const recovered = await reopened.restore();

    expect(recovered).toMatchObject({ status: 'paused', pointCount: 2 });
    expect(reopened.state).toBe('paused');
    expect(reopened.track[0]).toHaveLength(2);
    expect(reopened.elapsedMs()).toBe(120_000);
  });

  it('continues a recovered hike in a new segment', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(20, 15);
    await flush();

    const gps2 = new FakeLocation();
    const reopened = new Recorder(store, gps2, () => clock);
    await reopened.restore();
    reopened.resume();
    gps2.emit(100, 400);
    gps2.emit(120, 415);
    await flush();

    expect(reopened.track).toHaveLength(2);
    expect(store.pointList.map((p) => p.seq)).toEqual([0, 1, 2, 3]);
    expect(store.pointList.map((p) => p.segment)).toEqual([0, 0, 1, 1]);
  });

  it('saves a finished hike', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(20, 15);
    const hike = await recorder.finish();
    expect(hike).toMatchObject({ status: 'finished', pointCount: 2 });
    expect(hike!.preview).toHaveLength(2); // Thumbnail shape for the history list.
    expect(store.hikes.get(hike!.id)?.status).toBe('finished');
    expect(recorder.state).toBe('idle');
    expect(await store.findUnfinished()).toBeNull();
  });

  // A real hike on an iPhone with the screen locked lost 35 of 159 points:
  // some saves failed while iOS had the database suspended, and each point
  // was only ever tried once.
  it('keeps points whose save failed and saves them with the next one', async () => {
    await recorder.start('Test hike');
    store.failNextAppends = 2;
    for (let i = 0; i < 6; i++) {
      gps.emit(i * 20, i * 15);
      await flush();
    }
    const saved = await store.points(recorder.current!.id);
    expect(saved.map((p) => p.seq)).toEqual([0, 1, 2, 3, 4, 5]); // None missing.
    expect([...store.hikes.values()][0].pointCount).toBe(6); // Summary matches what's stored.
  });

  it('never stores a summary that counts points it has not stored', async () => {
    await recorder.start('Test hike');
    store.failNextAppends = 3;
    for (let i = 0; i < 3; i++) {
      gps.emit(i * 20, i * 15);
      await flush();
    }
    // Every save so far failed, so the stored hike still says 0 points, not 3.
    expect([...store.hikes.values()][0].pointCount).toBe(0);
    expect(store.pointList).toHaveLength(0);
  });

  it('saves points still waiting when the hike is finished', async () => {
    await recorder.start('Test hike');
    store.failNextAppends = 3; // Every save during the hike fails...
    for (let i = 0; i < 3; i++) {
      gps.emit(i * 20, i * 15);
      await flush();
    }
    const hike = await recorder.finish(); // ...and finishing tries again.
    expect(store.pointList.map((p) => p.seq)).toEqual([0, 1, 2]);
    expect(store.hikes.get(hike!.id)).toMatchObject({ status: 'finished', pointCount: 3 });
  });

  it('only warns about failed saves once they have kept failing for a minute', async () => {
    const errors: unknown[] = [];
    recorder.onSaveError((error) => errors.push(error));
    await recorder.start('Test hike');
    store.failNextAppends = 100;
    gps.emit(0, 0);
    await flush();
    clock += 30_000;
    gps.emit(20, 30);
    await flush();
    expect(errors).toHaveLength(0); // A brief hiccup: retried quietly.
    clock += 31_000;
    gps.emit(40, 61);
    await flush();
    expect(errors.length).toBeGreaterThan(0);
  });

  it('discards a "hike" with nothing recorded', async () => {
    await recorder.start('Oops');
    gps.emit(0, 0);
    expect(await recorder.finish()).toBeNull();
    expect(store.hikes.size).toBe(0);
    expect(store.pointList).toHaveLength(0);
  });

  it('draws the line on to the live position, without saving or counting it', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(3, 5); // Too small to save...
    const display = recorder.displayTrack(gps.lastFix);
    expect(display[0]).toHaveLength(2); // ...but drawn, so the line reaches the dot.
    expect(recorder.track[0]).toHaveLength(1);
    expect(recorder.current!.distanceMeters).toBe(0);
  });

  it('does not draw the line to a reading too inaccurate to trust, or while paused', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0);
    gps.emit(30, 10, 80); // ±80 m: skipped, and not drawn either.
    expect(recorder.displayTrack(gps.lastFix)).toBe(recorder.track);
    recorder.pause();
    gps.emit(410, 310);
    expect(recorder.displayTrack(gps.lastFix)).toBe(recorder.track);
  });

  it('keeps the altitude of each point, also after a restart', async () => {
    await recorder.start('Test hike');
    gps.emit(0, 0, 8, 100);
    gps.emit(20, 15, 8, 104);
    expect(recorder.path.map((p) => p.ele)).toEqual([100, 104]);
    await flush();
    const reopened = new Recorder(store, new FakeLocation(), () => clock);
    await reopened.restore();
    expect(reopened.path.map((p) => p.ele)).toEqual([100, 104]);
  });
});
