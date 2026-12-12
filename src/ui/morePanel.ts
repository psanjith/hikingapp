/** Things the "More" sheet can open; each is wired to a panel in main.ts. */
export type MoreTarget = 'maps' | 'routes' | 'hikes' | 'compass' | 'gps' | 'ready';

/**
 * The "More" sheet: one list of everything the app can do, so the map itself
 * only needs a handful of buttons. Reachable from the navigation bar, and
 * from the hike card while recording (when the navigation bar is hidden).
 */
export class MorePanel {
  constructor(
    private readonly dialog: HTMLDialogElement,
    open: (target: MoreTarget) => void,
  ) {
    dialog.querySelector('.panel-close')!.addEventListener('click', () => this.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) this.close();
    });
    for (const item of dialog.querySelectorAll<HTMLButtonElement>('[data-open]')) {
      item.addEventListener('click', () => {
        this.close();
        open(item.dataset.open as MoreTarget);
      });
    }
  }

  open(): void {
    this.dialog.showModal();
  }

  close(): void {
    this.dialog.close();
  }
}
