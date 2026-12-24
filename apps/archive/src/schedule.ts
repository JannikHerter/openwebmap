/** One stream to record. */
export interface Job {
  name: string;
  /** False: there was nothing (new). */
  record(now: number): Promise<boolean>;
}

export interface Rounds {
  /** Stops after the job that is running. */
  (): Promise<void>;
  /** When something was recorded last (ms; 0: never). */
  lastAt(): number;
  /** Per job: how long ago it recorded something, in seconds, and its last error. */
  status(): Record<string, { ageS: number | null; error?: string }>;
}

/**
 * Runs all jobs every `everyMs`, one after another: the archive is never in a hurry, and so the
 * services it asks have one request of it at a time. A job that fails doesn't stop the others.
 */
export function runEvery(
  everyMs: number,
  jobsOf: () => Job[] | Promise<Job[]>,
  log: (msg: string) => void,
  now: () => number = Date.now,
): Rounds {
  const seen = new Map<string, { at?: number; error?: string }>();
  let stopped = false;
  let lastAt = 0;
  let timer: NodeJS.Timeout | undefined;
  const fail = (name: string, e: unknown) => {
    const error = (e as Error).message;
    const s = seen.get(name) ?? {};
    if (s.error !== error) log(`${name}: ${error}`);
    seen.set(name, { ...s, error });
  };
  const round = async () => {
    const started = now();
    let jobs: Job[] = [];
    try {
      jobs = await jobsOf();
    } catch (e) {
      fail("jobs", e);
    }
    for (const job of jobs) {
      if (stopped) return;
      try {
        if (await job.record(now())) {
          lastAt = now();
          seen.set(job.name, { at: lastAt });
        }
      } catch (e) {
        fail(job.name, e);
      }
    }
    if (!stopped)
      timer = setTimeout(
        () => {
          running = round();
        },
        Math.max(1000, started + everyMs - now()),
      );
  };
  let running = round();
  const stop = async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
  return Object.assign(stop, {
    lastAt: () => lastAt,
    status: () =>
      Object.fromEntries(
        [...seen].map(([name, { at, error }]) => [
          name,
          {
            ageS: at === undefined ? null : Math.round((now() - at) / 1000),
            ...(error && { error }),
          },
        ]),
      ),
  });
}
