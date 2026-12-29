import { EngineHost } from "./host.ts";
import { readRange } from "./read.ts";
import { get, readRelease } from "./release.ts";

export interface Opened {
  host: EngineHost;
  /** the file with closed roads and speeds of now */
  live: URL | undefined;
}

/**
 * The engine with some of the datasets of the release in service, for a worker's questions one after the
 * other. `code`: its module's URL. `store`: bytes of unpacked blocks to keep.
 *
 * After an error the next question begins with the release that is in service then: the server keeps the
 * files of one that isn't any more for a day.
 */
export function openedEngine(code: string, datasets: readonly string[], store: number) {
  /** the URL that says which release is in service */
  const current = new URL(self.name, self.location.href);
  let engine: Promise<Opened> | undefined;

  async function open(): Promise<Opened> {
    const [release, file] = await Promise.all([
      readRelease(current, datasets),
      get(new URL(code, self.location.href)),
    ]);
    const module = await WebAssembly.compile(await file.arrayBuffer());
    const host = await EngineHost.load(module, readRange, store);
    for (const [name, packs] of release.datasets) host.dataset(name, packs);
    return { host, live: release.live };
  }

  return async <T>(signal: AbortSignal, use: (engine: Opened) => Promise<T>): Promise<T> => {
    engine ??= open();
    const asked = engine;
    let opened = false;
    try {
      const engine = await asked;
      opened = true;
      return await use(engine);
    } catch (error) {
      if (engine === asked && !(opened && signal.aborted)) engine = undefined;
      throw error;
    }
  };
}
