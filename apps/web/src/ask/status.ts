import type { AskStatus } from "@openwebmap/shared/ask";
import { useEffect, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { currentView } from "../map/MapView.tsx";
import type { Bounds } from "../search/pivot.ts";

// Whether the server can answer questions ("Ask the map", apps/ask). One without the service
// answers `{"off":true}` (the gateway), or with an error: then nothing in the app shows that
// there is such a thing.

/** After a failure (offline, a restart) the next look asks again, but not more often than this. */
const RETRY_MS = 60_000;

let known: AskStatus | undefined;
let asking: Promise<AskStatus | undefined> | undefined;
let failedAt = Number.NEGATIVE_INFINITY;

function parseStatus(answer: unknown): AskStatus | undefined {
  const { area, model } = (answer ?? {}) as { area?: unknown; model?: unknown };
  if (!Array.isArray(area) || area.length !== 4 || !area.every(Number.isFinite)) return undefined;
  return { area: area as Bounds, model: model === true };
}

async function askStatus(): Promise<AskStatus | undefined> {
  if (known || Date.now() - failedAt < RETRY_MS) return known;
  asking ??= fetch("/api/ask/v1/status", { signal: withTimeout() })
    .then(async (res) => (res.ok ? parseStatus(await res.json()) : undefined))
    .catch(() => undefined)
    .then((status) => {
      known = status;
      if (!status) failedAt = Date.now();
      asking = undefined;
      return status;
    });
  return asking;
}

/**
 * The service's status, asked for once `wanted` (when someone goes to search, say). A count asks
 * again each time it goes up, for as long as there is no answer.
 */
export function useAskStatus(wanted: boolean | number): AskStatus | undefined {
  const [status, setStatus] = useState(known);
  useEffect(() => {
    if (!wanted || status) return;
    let active = true;
    void askStatus().then((s) => {
      if (active) setStatus(s);
    });
    return () => {
      active = false;
    };
  }, [wanted, status]);
  return status;
}

/** About 10 km: someone just outside means the area too. */
const MARGIN_DEG = 0.1;

/** Whether the map shows some of the area there are facts for, or is close to it. */
export function nearArea([w, s, e, n]: Bounds, view = currentView()): boolean {
  const [vw, vs, ve, vn] = view.bounds ?? [...view.center, ...view.center];
  return (
    vw <= e + MARGIN_DEG && ve >= w - MARGIN_DEG && vs <= n + MARGIN_DEG && vn >= s - MARGIN_DEG
  );
}
