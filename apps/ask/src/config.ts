import { existsSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../../..");
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name: string, fallback: string) => {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
};

export const config = {
  port: Number(env("ASK_PORT", "8097")),
  host: env("ASK_HOST", "0.0.0.0"),
  /** The facts (scripts/build-store.ts). Without the file the service says it has none. */
  store: env("ASK_STORE", resolve(repoRoot, "data/ask/ask.sqlite")),
  /** The region's time zone: opening hours are read in the process's own. */
  timeZone: env("ASK_TIME_ZONE", "Europe/Berlin"),
  /**
   * A point's country says whose holidays count. This adds the state for an area that is all in
   * one ("de/DE-BW"), and the country for what lies outside every border we know.
   */
  holidays: env("ASK_HOLIDAYS", "de"),
  /** The language model for what our rules don't understand. No key, no model. */
  model: {
    key: env("ANTHROPIC_API_KEY", ""),
    name: env("ASK_MODEL", "claude-haiku-5-5"),
    /** The most it may cost in a day (UTC), in dollars. */
    usdPerDay: Number(env("ASK_MODEL_USD_PER_DAY", "0.5")),
    /** What was spent today; survives a restart. */
    budgetFile: env("ASK_BUDGET_FILE", resolve(repoRoot, "data/ask/budget.json")),
    /** Questions per visitor that go to the model: so many at once, so many in a day. */
    visitorBurst: Number(env("ASK_MODEL_VISITOR_BURST", "10")),
    visitorPerDay: Number(env("ASK_MODEL_VISITOR_PER_DAY", "40")),
    /** ... and how much of the day's dollars, whatever they cost: with a dear model a few are a lot. */
    visitorShare: Number(env("ASK_MODEL_VISITOR_SHARE", "0.2")),
  },
};
