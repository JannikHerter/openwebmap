// Which of the shared slots an experiment on GitHub's runners takes: for each of its jobs the
// one that is free first (docs/development.md#experiments-on-githubs-runners).
// .github/workflows/experiment-slots.yml runs it at the start of an experiment. A slot is a
// concurrency group with a queue, so a job waits for it without a runner.
//
//   GITHUB_REPOSITORY=… GITHUB_TOKEN=… node scripts/ci/experiment-slots.ts <jobs> <minutes of one>
//
// prints `slots=["experiment-2",…]`, one per job, and `booking=<name>` for $GITHUB_OUTPUT. The
// run then uploads an artifact with that name, which tells later runs what this one holds.

/** Slots by day, and at night, when hardly any pull request is pushed. */
export const DAY_SLOTS = 5;
export const NIGHT_SLOTS = 12;
/** Slot 1 is for jobs of at most this many minutes: a short one never waits hours for a long one. */
export const SHORT_MINUTES = 20;
/** The night by the clock in Berlin: from 23:00 to 7:00. */
const NIGHT_FROM = 23;
const NIGHT_TO = 7;

const MINUTE = 60_000;

export interface Booking {
  /** when it was made (ms) */
  at: number;
  slots: number[];
  /** what each of its jobs takes */
  minutes: number;
}

export function bookingName({ slots, minutes }: Pick<Booking, "slots" | "minutes">): string {
  return `experiment-slots_${slots.join("-")}_${minutes}`;
}

export function parseBooking(name: string, at: number): Booking | undefined {
  const match = /^experiment-slots_(\d+(?:-\d+)*)_(\d+)$/.exec(name);
  if (!match?.[1]) return undefined;
  return { at, slots: match[1].split("-").map(Number), minutes: Number(match[2]) };
}

/** Minutes from `at` until the night is over, 0 by day. */
export function nightLeft(at: number): number {
  const [hour = 0, minute = 0] = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(at)
    .split(":")
    .map(Number);
  if (hour < NIGHT_FROM && hour >= NIGHT_TO) return 0;
  return ((NIGHT_TO + 24 - hour) % 24) * 60 - minute;
}

/** A slot for each of `jobs` jobs. `bookings`: those of the runs that haven't finished. */
export function chooseSlots(
  bookings: Booking[],
  jobs: number,
  minutes: number,
  now: number,
): number[] {
  const freeAt = new Map<number, number>();
  for (const booking of bookings.toSorted((a, b) => a.at - b.at)) {
    for (const slot of booking.slots) {
      freeAt.set(slot, Math.max(freeAt.get(slot) ?? 0, booking.at) + booking.minutes * MINUTE);
    }
  }
  // a booking that is over by its own estimate still counts: its run is going
  for (const [slot, at] of freeAt) freeAt.set(slot, Math.max(at, now + MINUTE));

  const chosen: number[] = [];
  for (let job = 0; job < jobs; job++) {
    const first = minutes <= SHORT_MINUTES ? 1 : 2;
    let best = first;
    for (let slot = first + 1; slot <= NIGHT_SLOTS; slot++) {
      const at = freeAt.get(slot) ?? now;
      if (slot > DAY_SLOTS && nightLeft(at) < minutes) continue;
      if (at < (freeAt.get(best) ?? now)) best = slot;
    }
    chosen.push(best);
    freeAt.set(best, (freeAt.get(best) ?? now) + minutes * MINUTE);
  }
  return chosen;
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(
    `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`,
    {
      headers: {
        authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
      },
    },
  );
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

/**
 * The bookings of the runs that haven't finished. For some seconds after each change of its status
 * a run is in none of GitHub's lists by status, and the run that has just booked changes its own:
 * its next job starts. The list of all runs always has it. Its newest page goes back minutes on a
 * busy day, hours at night; what is older comes from the lists by status.
 */
export async function currentBookings(): Promise<Booking[]> {
  const runs = await Promise.all(
    ["", "status=in_progress&", "status=queued&", "status=pending&", "status=waiting&"].map(
      (filter) =>
        api<{ workflow_runs: { id: number; status: string }[] }>(`runs?${filter}per_page=100`),
    ),
  );
  const going = runs
    .flatMap((page) => page.workflow_runs)
    .filter((run) => run.status !== "completed");
  const ids = new Set(going.map((run) => run.id));
  const artifacts = await Promise.all(
    [...ids].map((id) =>
      api<{ artifacts: { name: string; created_at: string }[] }>(
        `runs/${id}/artifacts?per_page=100`,
      ),
    ),
  );
  return artifacts
    .flatMap((page) => page.artifacts)
    .flatMap(({ name, created_at }) => parseBooking(name, Date.parse(created_at)) ?? []);
}

if (import.meta.main) {
  const [jobs = 1, minutes = 60] = process.argv.slice(2).map(Number);
  if (!Number.isInteger(jobs) || !Number.isInteger(minutes) || jobs < 1 || minutes < 1) {
    throw new Error("usage: experiment-slots.ts <jobs> <minutes>");
  }
  const bookings = await currentBookings();
  const slots = chooseSlots(bookings, jobs, minutes, Date.now());
  console.error(
    `${bookings.length} other experiments are going or waiting: ${JSON.stringify(bookings)}`,
  );
  console.log(`slots=${JSON.stringify(slots.map((slot) => `experiment-${slot}`))}`);
  console.log(`booking=${bookingName({ slots, minutes })}`);
}
