/**
 * At most `max` at once and `queue` waiting. Other sites' questions share few of these, so that
 * however many come, most of the server stays free for our own apps' visitors.
 */
export class Lanes {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly max: number;
  private readonly queue: number;

  constructor(max: number, queue: number) {
    this.max = max;
    this.queue = queue;
  }

  get busy(): boolean {
    return this.active >= this.max && this.waiting.length > 0;
  }

  /** Returns how to leave, or nothing when the queue is full or the visitor has gone. */
  async enter(signal: AbortSignal): Promise<(() => void) | undefined> {
    if (signal.aborted) return undefined;
    if (this.active < this.max) this.active++;
    else {
      if (this.waiting.length >= this.queue) return undefined;
      // whoever leaves hands over the place: `active` stays as it is
      const entered = await new Promise<boolean>((resolve) => {
        const mine = () => {
          signal.removeEventListener("abort", gone);
          resolve(true);
        };
        const gone = () => {
          const i = this.waiting.indexOf(mine);
          if (i >= 0) this.waiting.splice(i, 1);
          resolve(false);
        };
        this.waiting.push(mine);
        signal.addEventListener("abort", gone, { once: true });
      });
      if (!entered) return undefined;
    }
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    };
  }
}
