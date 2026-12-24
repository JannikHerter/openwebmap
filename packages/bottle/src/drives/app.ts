import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { Files } from "../sim/files.ts";
import type { Kernel } from "../sim/kernel.ts";
import type { Graph } from "../world/roads.ts";
import { closeRouters, Router } from "../world/router.ts";

export type Mode = "auto" | "bicycle" | "pedestrian";

/** What navigation needs of the web app's `Route` (apps/web/src/directions/valhalla.ts). */
export interface AppRoute {
  shape: Position[];
  maneuvers: Array<{
    type: number;
    beginShapeIndex: number;
    endShapeIndex: number;
    lengthM: number;
    timeS: number;
    stop?: number;
  }>;
  lengthM: number;
  timeS: number;
  hasHighway: boolean;
  hasFerry: boolean;
}

interface WebApp {
  fetchRoutes(waypoints: Position[], mode: Mode, options: object): Promise<AppRoute[]>;
  DEFAULT_ROUTE_OPTIONS: object;
  RoutingError: new (...args: never[]) => Error;
}

// (by a path that tsc doesn't follow: the app is checked with settings of its own)
const VALHALLA = new URL("../../../../apps/web/src/directions/valhalla.ts", import.meta.url).href;
const TAR = "/bottle/valhalla/traffic.tar";

/** Asks the bottle's router as the web app does, and reads the answer with the app's code. */
export async function openRouter(graph: Graph, kernel: Kernel) {
  const app = (await import(/* @vite-ignore */ VALHALLA)) as WebApp;
  const dir = mkdtempSync(join(tmpdir(), "bottle-drives-"));
  const files = new Files(kernel, dir);
  files.replace("/bottle/valhalla/valhalla_tiles.tar", graph.tilesTar);
  files.replace(TAR, graph.trafficTar);
  const router = new Router(graph, files, TAR, () => kernel.now);
  let heading: number | undefined;
  const answer = async (url: string, init: RequestInit) => {
    const asked = JSON.parse(String(init.body));
    if (heading !== undefined && asked.locations)
      Object.assign(asked.locations[0], { heading, heading_tolerance: 60 });
    const { status, headers, body } = router.handle({
      method: "POST",
      url: `http://valhalla:8002${url.replace("/api/route", "")}`,
      headers: {},
      body: new TextEncoder().encode(JSON.stringify(asked)),
      from: "drives",
    });
    return new Response(Buffer.from(body), { status, headers });
  };
  return {
    /**
     * The app's first route, undefined where there is no way. `towards`: where a car is driving to
     * (degrees). It goes into each request, as both apps send it since the shared navigation rules.
     */
    async ask(waypoints: Position[], mode: Mode, towards?: number): Promise<AppRoute | undefined> {
      const real = globalThis.fetch;
      heading = towards;
      globalThis.fetch = answer as typeof fetch;
      try {
        return (await app.fetchRoutes(waypoints, mode, app.DEFAULT_ROUTE_OPTIONS))[0];
      } catch (error) {
        if (error instanceof app.RoutingError) return undefined;
        throw error;
      } finally {
        globalThis.fetch = real;
      }
    },
    close() {
      closeRouters();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
