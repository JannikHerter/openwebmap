import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { RateLimiter } from "@openwebmap/shared/limits";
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
const [country = "de", state] = config.holidays.split("/");
let ask: AppDeps["ask"];
if (existsSync(config.store)) {
  const store = new Store(config.store);
  const dishes = store.dishWords();
  mkdirSync(dirname(model.budgetFile), { recursive: true });
  const reader = new Reader({
    lexicon: { isDish: (word) => dishes.has(word) },
    log,
    ...(model.key && model.usdPerDay > 0
      ? {
          model: new Claude({ model: model.name, messages: messagesFor(model.key) }),
          budget: new Budget(model.budgetFile, model.usdPerDay, () => new Date()),
          visitors: new RateLimiter(model.visitorBurst, model.visitorPerDay / 86_400),
          shares: new RateLimiter(
            model.usdPerDay * model.visitorShare,
            (model.usdPerDay * model.visitorShare) / 86_400,
          ),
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
} else log(`no facts at ${config.store}: asking is off`);

const app = createApp({
  ...(ask ? { ask } : {}),
  clock: () => ({ now: new Date(), holidays: () => ({ country, ...(state ? { state } : {}) }) }),
  limits: { parse: new RateLimiter(20, 0.5), answer: new RateLimiter(30, 1) },
});
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, ({ port }) =>
  log(`ask service on :${port}`),
);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => process.exit(0));
