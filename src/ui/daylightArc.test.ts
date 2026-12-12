import { describe, expect, it } from 'vitest';
import { arcPoint, dayFraction } from './daylightArc';

const HOUR = 3_600_000;

describe('dayFraction', () => {
  const sunrise = 8 * HOUR;
  const sunset = 16 * HOUR;

  it('is 0 at sunrise, 1/2 at midday and 1 at sunset', () => {
    expect(dayFraction(sunrise, sunrise, sunset)).toBe(0);
    expect(dayFraction(12 * HOUR, sunrise, sunset)).toBe(0.5);
    expect(dayFraction(sunset, sunrise, sunset)).toBe(1);
  });

  it('stays on the arc before sunrise and after sunset', () => {
    expect(dayFraction(6 * HOUR, sunrise, sunset)).toBe(0);
    expect(dayFraction(18 * HOUR, sunrise, sunset)).toBe(1);
  });
});

describe('arcPoint', () => {
  it('starts and ends on the horizon, highest at midday', () => {
    const [, startY] = arcPoint(0);
    const [, endY] = arcPoint(1);
    const [, middayY] = arcPoint(0.5);
    expect(startY).toBeCloseTo(endY);
    expect(middayY).toBeLessThan(startY); // SVG y grows downwards.
  });

  it('moves left to right through the day', () => {
    expect(arcPoint(0.25)[0]).toBeLessThan(arcPoint(0.75)[0]);
  });
});
