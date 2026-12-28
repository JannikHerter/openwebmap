import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * The hard limit of what the language model may cost in a day. The most a request can cost is
 * booked before it is sent, and what it did cost afterwards, so requests at the same time can't
 * go over it together. The sum is on disk: a restart doesn't start a new day. If it can't be
 * written, nothing is spent.
 */
export class Budget {
  private readonly file: string;
  private readonly perDay: number;
  private readonly now: () => Date;
  private day = "";
  private spent = 0;
  private booked = 0;
  private calls = 0;

  constructor(file: string, usdPerDay: number, now: () => Date) {
    this.file = file;
    this.perDay = usdPerDay;
    this.now = now;
    try {
      const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (
        typeof kept.day === "string" &&
        Number.isFinite(kept.usd) &&
        Number.isFinite(kept.calls)
      ) {
        this.day = kept.day;
        this.spent = kept.usd as number;
        this.calls = kept.calls as number;
      } else throw new Error("not a budget");
    } catch (err) {
      // no file: the first day. An unreadable one: this day is over, somebody has to look
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.day = this.today();
        this.spent = usdPerDay;
      }
    }
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  private save(): boolean {
    try {
      writeFileSync(
        `${this.file}.new`,
        JSON.stringify({ day: this.day, usd: this.spent + this.booked, calls: this.calls }),
      );
      renameSync(`${this.file}.new`, this.file);
      return true;
    } catch {
      return false;
    }
  }

  get state() {
    this.turn();
    return { day: this.day, usd: this.spent, calls: this.calls, perDay: this.perDay };
  }

  private turn() {
    const today = this.today();
    if (today === this.day) return;
    this.day = today;
    this.spent = 0;
    this.calls = 0;
  }

  /** Books `most` dollars; undefined if the day has none left. Call the result with the real cost. */
  book(most: number): ((cost: number) => void) | undefined {
    this.turn();
    if (this.spent + this.booked + most > this.perDay) return undefined;
    this.booked += most;
    this.calls++;
    if (!this.save()) {
      this.booked -= most;
      this.calls--;
      return undefined;
    }
    let open = true;
    return (cost) => {
      if (!open) return;
      open = false;
      this.turn();
      this.booked -= most;
      this.spent += cost;
      this.save();
    };
  }
}
