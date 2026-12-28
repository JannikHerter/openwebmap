import { type NamedPatch, planted } from "./patch.ts";

/**
 * Faults made up to test the bottle itself: rules that never fail prove nothing. None of them is
 * a past bug of ours. `pnpm --filter @openwebmap/bottle bottle 1-8 --fault=<name>`.
 */
const T = "apps/traffic/src";
const W = "apps/web/src";
export const FAULTS: Record<string, () => NamedPatch> = {
  "a closure blocks outside its hours": () =>
    planted(
      `${T}/sources/autobahn.ts`,
      "const blocking = active && routable;",
      "const blocking = routable;",
    ),
  "a dead detector counts": () =>
    planted(
      `${T}/sources/ndw.ts`,
      "return now - Date.parse(measuredAt) <= MAX_VALUE_AGE_MS;",
      "return true;",
    ),
  "German summer time all year": () =>
    planted(
      `${T}/schedule.ts`,
      "let t = guess - offsetMs(guess, zone);\n  const corrected = guess - offsetMs(t, zone);",
      "let t = guess - 2 * 3600_000;\n  const corrected = t;",
    ),
  "a silent feed is believed for ever": () =>
    planted(
      `${T}/state.ts`,
      "s.status.pollIntervalS * 1000 * (s.source.timedNotices ? 2 : 4)",
      "Number.POSITIVE_INFINITY",
    ),
  "a new graph gets the old roads' numbers": () =>
    planted(
      `${T}/live-worker.ts`,
      "      speeds.clear();\n      writer.reopen();",
      "      writer.reopen();",
    ),
  "the archive isn't opened again": () =>
    planted(`${T}/live-worker.ts`, "      writer.reopen();\n", ""),
  "one failed request opens the roads": () =>
    planted(`${T}/sources/autobahn.ts`, "KEEP_LAST_MS = 30 * 60_000", "KEEP_LAST_MS = 0"),
  "the open map isn't refreshed": () =>
    planted(
      `${W}/traffic/TrafficLayer.tsx`,
      'setInterval(() => !failures && refresh("force"), REFRESH_MS)',
      "setInterval(() => {}, REFRESH_MS)",
    ),
  "nobody looks at closures ahead": () =>
    planted(
      `${W}/nav/traffic.ts`,
      "return ahead.filter((a) => a.event.blocking && a.aheadM > 0)",
      "return ahead.filter(() => false)",
    ),
  "the events keep their ETag for ever": () =>
    planted(
      `${T}/server.ts`,
      // (this one answers for /v1/events too)
      'app.use("/v1/events/*", etag({ weak: true }))',
      'app.use("/v1/events/*", etag({ weak: true, generateDigest: () => new Uint8Array([1]).buffer }))',
    ),
  "one address never answers": () =>
    planted(
      `${T}/server.ts`,
      'app.get("/v1/sources", (c) => {',
      'app.get("/v1/sources", async (c) => {\n    await new Promise(() => {});',
    ),
  "nobody notices the arrival": () =>
    planted(
      `${W}/nav/Navigation.tsx`,
      "progress.remainingM < ARRIVAL_M &&",
      "progress.remainingM < -1 &&",
    ),
  "routes without live traffic": () =>
    planted(
      `${W}/directions/valhalla.ts`,
      '["freeflow", "constrained", "predicted", "current"]',
      '["freeflow", "constrained", "predicted"]',
    ),
};
