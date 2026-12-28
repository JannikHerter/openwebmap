/**
 * Whose turn it is: one request at a time per host and per server, with a pause after each.
 * Many small businesses share one server, so a hundred polite visits side by side can still be
 * a rude one.
 */
export interface Pace {
  /** Between two requests to one host. */
  hostMs: number;
  /** Between two requests to one IP address, whatever the host. */
  serverMs: number;
}

export class Turns {
  /** The end of the last turn in each queue, with its pause. */
  private readonly tails = new Map<string, Promise<void>>();
  private readonly pace: Pace;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(pace: Pace, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
    this.pace = pace;
    this.sleep = sleep;
  }

  /** Resolves when it is this request's turn; call the result when the answer is there. */
  async take(host: string, address: string, delayMs = 0): Promise<() => void> {
    const ends = [
      await this.queue(`host ${host}`, Math.max(this.pace.hostMs, delayMs)),
      await this.queue(`server ${address}`, this.pace.serverMs),
    ];
    return () => {
      for (const end of ends) end();
    };
  }

  private async queue(key: string, pauseMs: number): Promise<() => void> {
    const before = this.tails.get(key);
    let end = () => {};
    const tail = new Promise<void>((r) => {
      end = r;
    }).then(() => this.sleep(pauseMs));
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    await before;
    return end;
  }
}
