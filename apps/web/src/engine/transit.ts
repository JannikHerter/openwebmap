import { type Cost, EngineHost } from "./host.ts";
import { readRange } from "./read.ts";

// Public transport worked out on this device from one static file (docs/engine-transit.md), instead of by the
// server. Development only, with `?engine=transit` in the address: the files aren't deployed yet. They come from
// /tiles/ (OWM_TILES=<folder> pnpm dev:web): manifest.json, transit.wasm and the timetable.

const BASE = "/tiles/";
let loading: Promise<EngineHost> | undefined;

async function open(): Promise<EngineHost> {
  const [manifest, module] = await Promise.all(
    ["manifest.json", "transit.wasm"].map(async (file) => {
      const response = await fetch(BASE + file);
      if (!response.ok) throw new Error(`${file}: status ${response.status}`);
      return response;
    }),
  );
  if (!manifest || !module) throw new Error("no engine");
  const { transit } = await manifest.json();
  const engine = await EngineHost.load(
    await WebAssembly.compile(await module.arrayBuffer()),
    readRange,
  );
  engine.dataset("transit", [{ ...transit, url: BASE + transit.url }]);
  return engine;
}

/**
 * The answer to `/api/transit/v6/plan?<query>` in the server's form; undefined when it takes something the engine can't do
 * (yet), such as shared bikes: then the server is asked.
 */
export async function planHere(query: string, signal?: AbortSignal): Promise<unknown> {
  loading ??= open();
  loading.catch(() => {
    loading = undefined;
  });
  const engine = await loading;
  const start = performance.now();
  const request = new TextEncoder().encode(`${query}&now=${Date.now()}`);
  const { answer, cost } = await engine.ask("transit", request, signal);
  const plan = JSON.parse(new TextDecoder().decode(answer));
  report(performance.now() - start, cost, plan.error);
  return plan.error === undefined ? plan : undefined;
}

function report(ms: number, { roundTrips, bytes }: Cost, error?: string) {
  const what = error ?? `${roundTrips} round trips, ${Math.round(bytes / 1024)} KB`;
  console.info(`[engine] public transport in ${Math.round(ms)} ms: ${what}`);
}
