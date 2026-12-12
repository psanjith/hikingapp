import { formatClock } from './format';

/** What the arc shows: today's daylight, where "now" is in it, and when to turn around. */
export interface DaylightArcData {
  sunrise: number;
  sunset: number;
  now: number;
  /** When to turn around (or be heading back by), drawn as a small diamond. Null to leave out. */
  marker: number | null;
}

const WIDTH = 330;
const HEIGHT = 76;
const PAD_X = 8;
/** Where the horizon line is, and how high the sun climbs above it (px). */
const HORIZON_Y = 52;
const RISE = 44;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** How far through the day `time` is: 0 at sunrise, 1 at sunset (clamped). */
export function dayFraction(time: number, sunrise: number, sunset: number): number {
  if (sunset <= sunrise) return 0;
  return Math.min(1, Math.max(0, (time - sunrise) / (sunset - sunrise)));
}

/** A point on the sun's path: a simple half-sine from horizon to horizon. */
export function arcPoint(fraction: number): [number, number] {
  const x = PAD_X + fraction * (WIDTH - 2 * PAD_X);
  const y = HORIZON_Y - Math.sin(Math.PI * fraction) * RISE;
  return [x, y];
}

function arcPath(from: number, to: number): string {
  const steps = 40;
  const points = Array.from({ length: steps + 1 }, (_, i) => arcPoint(from + ((to - from) * i) / steps));
  return 'M' + points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L');
}

function node<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

/**
 * Draws the day as the sun's path from sunrise to sunset: solid orange for
 * the daylight already used, dotted for what's left, the sun where it is now,
 * and a diamond (a trail marker) at the turnaround time.
 *
 * It's a picture of the same numbers the text above it gives, so a hiker can
 * see at a glance how much of the day is left. Colours come from the CSS.
 */
export function drawDaylightArc(svg: SVGSVGElement, data: DaylightArcData, clock = formatClock): void {
  const now = dayFraction(data.now, data.sunrise, data.sunset);
  svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);
  const [sunX, sunY] = arcPoint(now);

  const children: SVGElement[] = [
    node('line', { class: 'arc-base', x1: PAD_X, y1: HORIZON_Y, x2: WIDTH - PAD_X, y2: HORIZON_Y }),
    node('path', { class: 'arc-future', d: arcPath(now, 1) }),
  ];
  if (now > 0) children.push(node('path', { class: 'arc-past', d: arcPath(0, now) }));
  if (data.marker !== null) {
    const [mx, my] = arcPoint(dayFraction(data.marker, data.sunrise, data.sunset));
    children.push(node('rect', { class: 'arc-marker', x: mx - 5, y: my - 5, width: 10, height: 10, rx: 2, transform: `rotate(45 ${mx} ${my})` }));
  }
  children.push(node('circle', { class: 'arc-sun', cx: sunX, cy: sunY, r: 7 }));

  const label = (x: number, anchor: string, text: string) => {
    const t = node('text', { x, y: HEIGHT - 4, 'text-anchor': anchor });
    t.textContent = text;
    return t;
  };
  children.push(
    label(PAD_X, 'start', `Sunrise ${clock(data.sunrise)}`),
    label(WIDTH - PAD_X, 'end', `Sunset ${clock(data.sunset)}`),
  );
  svg.replaceChildren(...children);
}
