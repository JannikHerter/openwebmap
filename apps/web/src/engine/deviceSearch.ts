import type { Answer } from "./deviceSearch.worker.ts";
import { Asker } from "./questions.ts";

/** The search on this device (engine/crates/owm-search): the geocoder's answers from static files. */
export class DeviceSearch {
  private readonly asker: Asker<string, Answer>;

  /** The URL that says which release of the files is in service (`/data/current.json`). */
  constructor(current: string) {
    this.asker = new Asker(
      () =>
        new Worker(new URL("./deviceSearch.worker.ts", import.meta.url), {
          type: "module",
          name: current,
        }),
    );
  }

  /**
   * Answers a request as the geocoder would ("/api?q=…", "/reverse?…"). Rejects when the files can't be
   * loaded or the signal aborts: what is loading for it goes on, the next letter needs most of it.
   */
  async ask(request: string, signal: AbortSignal): Promise<Response> {
    const { status, body } = await this.asker.ask(request, signal);
    return new Response(body, { status });
  }
}
