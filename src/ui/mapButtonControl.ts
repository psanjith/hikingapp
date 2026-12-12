import type * as maplibregl from 'maplibre-gl';

export interface MapButtonOptions {
  label: string;
  /** Inline SVG markup. */
  icon: string;
  className?: string;
  onClick: () => void;
}

/**
 * A round glass button that lives in MapLibre's control stack, so it and
 * MapLibre's own attribution stack neatly without overlapping.
 */
export class MapButtonControl implements maplibregl.IControl {
  private readonly container = document.createElement('div');
  readonly button = document.createElement('button');

  constructor({ label, icon, className, onClick }: MapButtonOptions) {
    this.container.className = 'map-btn-ctrl';
    this.button.type = 'button';
    this.button.className = `map-btn ${className ?? ''}`.trim();
    this.button.setAttribute('aria-label', label);
    this.button.innerHTML = icon;
    this.button.addEventListener('click', onClick);
    this.container.append(this.button);
  }

  /** Visual on/off state, e.g. filled while the map is following the user. */
  setActive(active: boolean): void {
    this.button.classList.toggle('is-active', active);
    this.button.setAttribute('aria-pressed', String(active));
  }

  onAdd(): HTMLElement {
    return this.container;
  }

  onRemove(): void {
    this.container.remove();
  }
}

/** "Centre on me": a navigation arrow. */
export const LOCATE_ICON = `
<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M3 11 21 3l-8 18-2-8-8-2Z"/>
</svg>`;

export const COMPASS_ICON = `
<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
  <circle cx="12" cy="12" r="9"/>
  <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>
</svg>`;
