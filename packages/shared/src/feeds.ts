import { describeError } from "./errors.ts";
import type { FeedStatus } from "./index.ts";

/** What is known about a feed before it is asked. */
export type FeedInfo = Omit<
  FeedStatus,
  "lastSuccessAt" | "lastAttemptAt" | "lastError" | "dataAt" | "itemCount" | "feedCount"
>;

/** Error texts are public (`/v1/sources`) and some publishers' are long. */
const MAX_ERROR = 300;

/** How one feed is doing, kept by the code that reads it. */
export class Feed {
  private readonly info: FeedInfo;
  private items = 0;
  private successAt = 0;
  private triedAt = 0;
  private newest = 0;
  private error: string | undefined;

  constructor(info: FeedInfo) {
    this.info = info;
  }

  get pollIntervalS(): number {
    return this.info.pollIntervalS;
  }

  /** When it was last asked (ms), 0: never. */
  get attemptedAt(): number {
    return this.triedAt;
  }

  /**
   * It answered with `items` things we can use. `at`: when, for a copy from disk; `dataAt`: the
   * newest time in the data (ms), if it has any.
   */
  ok(
    items: number,
    { at = Date.now(), dataAt }: { at?: number; dataAt?: number | undefined } = {},
  ) {
    this.items = items;
    this.successAt = Math.max(this.successAt, at);
    this.triedAt = Math.max(this.triedAt, at);
    // (a clock ahead of ours mustn't make old data look new for longer)
    if (dataAt !== undefined && Number.isFinite(dataAt))
      this.newest = Math.max(this.newest, Math.min(dataAt, at));
    this.error = undefined;
  }

  fail(err: unknown, at = Date.now()): void {
    this.triedAt = Math.max(this.triedAt, at);
    this.error = describeError(err).slice(0, MAX_ERROR);
  }

  /** Runs what asks the feed (and calls `ok`); its error is kept and passed on. */
  async watch<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      this.fail(err);
      throw err;
    }
  }

  get status(): FeedStatus {
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      ...this.info,
      itemCount: this.items,
      ...(this.successAt ? { lastSuccessAt: iso(this.successAt) } : {}),
      ...(this.triedAt ? { lastAttemptAt: iso(this.triedAt) } : {}),
      ...(this.error ? { lastError: this.error } : {}),
      ...(this.newest ? { dataAt: iso(this.newest) } : {}),
    };
  }
}
