import type { LngLat } from "../lib/geo.ts";
import type { Question, Times } from "./driving.worker.ts";
import { Asker } from "./questions.ts";

/** Driving times worked out on this device (engine/crates/owm-route), from static files. */
export class DeviceDriving {
  private readonly asker: Asker<Question, Times>;

  /** The URL that says which release of the files is in service (`/data/current.json`). */
  constructor(current: string) {
    this.asker = new Asker(
      () =>
        new Worker(new URL("./driving.worker.ts", import.meta.url), {
          type: "module",
          name: current,
        }),
    );
  }

  /** Seconds by car to at most 100 places (`MOST` in the engine's ask.rs), null where no road leads. */
  times(from: LngLat, to: LngLat[], signal: AbortSignal): Promise<Times> {
    return this.asker.ask({ from, to }, signal);
  }
}
