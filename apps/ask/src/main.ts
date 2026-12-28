import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { ASK_QUESTION_MAX } from "@openwebmap/shared/ask";
import { RateLimiter } from "@openwebmap/shared/limits";
import { holidaysAt } from "./area.ts";
import { config } from "./config.ts";
import { Engine } from "./engine.ts";
import { Budget } from "./model/budget.ts";
import { Claude, messagesFor } from "./model/claude.ts";
import { Reader } from "./model/reader.ts";
import { type AppDeps, createApp } from "./server.ts";
import { Store } from "./store.ts";

// (Node reads it again when it is set; every date in time.ts is a local one)
process.env.TZ = config.timeZone;
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

const { model } = config;
/** Dollars that one visitor may use up at once; it fills up again over a day. */
const share = model.usdPerDay * model.visitorShare;
let ask: AppDeps["ask"];
if (existsSync(config.store) && Store.readable(config.store)) {
  const store = new Store(config.store);
  mkdirSync(dirname(model.budgetFile), { recursive: true });
  const claude =
    model.key && model.usdPerDay > 0
      ? new Claude({ model: model.name, messages: messagesFor(model.key) })
      : undefined;
  const most = claude?.most("?".repeat(ASK_QUESTION_MAX)) ?? 0;
  if (most > share)
    log(
      `model: a question can cost $${most.toFixed(3)} with ${model.name}, more than a visitor's share ($${share.toFixed(3)}): long ones are refused. Raise ASK_MODEL_USD_PER_DAY or ASK_MODEL_VISITOR_SHARE`,
    );
  const reader = new Reader({
    lexicon: store.lexicon(),
    log,
    onePlace: !config.outings,
    ...(claude
      ? {
          model: claude,
          budget: new Budget(model.budgetFile, model.usdPerDay, () => new Date()),
          visitors: new RateLimiter(model.visitorBurst, model.visitorPerDay / 86_400),
          shares: new RateLimiter(share, share / 86_400),
        }
      : {}),
  });
  ask = { area: store.area, engine: new Engine(store), reader };
  log(`facts: ${JSON.stringify(store.counts())}`);
  log(
    reader.hasModel
      ? `model: ${model.name}, at most $${model.usdPerDay} a day`
      : "model: none, rules only",
  );
} else log(`no facts of this version at ${config.store}: asking is off`);

const app = createApp({
  ...(ask ? { ask } : {}),
  clock: () => ({ now: new Date(), holidays: holidaysAt(config.holidays) }),
  limits: { parse: new RateLimiter(20, 0.5), answer: new RateLimiter(30, 1) },
});
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, ({ port }) =>
  log(`ask service on :${port}`),
);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => process.exit(0));
