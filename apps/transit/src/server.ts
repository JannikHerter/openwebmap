import { Hono } from "hono";
import { MotisError } from "./motis.ts";
import { type PlanDeps, PlanError, plan } from "./plan.ts";
import { ValhallaError } from "./valhalla.ts";

export interface AppDeps extends PlanDeps {
  /** GBFS status for /health (feeds, vehicles, last update). */
  sharingStatus?: () => unknown;
  /** Plans computed at once, and waiting beyond that (more: 503). */
  maxPlans?: number;
  maxQueued?: number;
}

/** At most `max` at once, at most `queue` waiting; undefined when even the queue is full. */
export class Gate {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly max: number;
  private readonly queue: number;
  constructor(max: number, queue: number) {
    this.max = max;
    this.queue = queue;
  }
  async enter(): Promise<(() => void) | undefined> {
    if (this.active >= this.max) {
      if (this.waiting.length >= this.queue) return undefined;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.active--;
      this.waiting.shift()?.();
    };
  }
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  // each plan with shared vehicles asks Valhalla for dozens of trees: don't pile them up
  const gate = new Gate(deps.maxPlans ?? 16, deps.maxQueued ?? 64);

  app.get("/api/v6/plan", async (c) => {
    const params = new URL(c.req.url).searchParams;
    const leave = await gate.enter();
    if (!leave) return c.json({ error: "busy" }, 503);
    try {
      const res = await plan(deps, params, c.req.raw.signal);
      return c.json(res);
    } catch (e) {
      if (e instanceof PlanError) return c.json({ error: e.message }, e.status as 400);
      // MOTIS' own answer for bad requests (unknown parameter values …), as it would be
      if (e instanceof MotisError && e.status >= 400 && e.status < 500)
        return c.body(e.body, e.status as 400, { "content-type": "application/json" });
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      console.error(`${new Date().toISOString()} plan failed:`, e instanceof Error ? e.message : e);
      const status = e instanceof ValhallaError || e instanceof MotisError ? 502 : 500;
      return c.json({ error: "plan failed" }, status);
    } finally {
      leave();
    }
  });

  app.get("/health", (c) => c.json({ ok: true, sharing: deps.sharingStatus?.() }));
  return app;
}
