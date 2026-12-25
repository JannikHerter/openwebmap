import { ASK_QUESTION_MAX, type AskStatus } from "@openwebmap/shared/ask";
import { clientKey, type RateLimiter } from "@openwebmap/shared/limits";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import type { Clock, Engine } from "./engine.ts";
import KIND_NAMES from "./kind-names.json" with { type: "json" };
import type { Reader } from "./model/reader.ts";
import { readAnswerRequest, readQuery } from "./query.ts";
import type { Box } from "./store.ts";

export interface AppDeps {
  /** Without facts there is nothing to ask. */
  ask?: { area: Box; engine: Engine; reader: Reader };
  clock: () => Clock;
  limits: { parse: RateLimiter; answer: RateLimiter };
}

const remoteOf = (c: Context) =>
  (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
    ?.remoteAddress;
const visitorOf = (c: Context) => clientKey(c.req.header("x-client-ip"), remoteOf(c));

export function createApp({ ask, clock, limits }: AppDeps): Hono {
  const app = new Hono();
  app.use(compress());
  app.get("/health", (c) => c.json({ ok: true, facts: !!ask }));

  const v1 = new Hono();
  // a question is nobody else's business: no cache in between keeps it
  v1.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });
  const limited =
    (limiter: RateLimiter): MiddlewareHandler =>
    async (c, next) => {
      if (!limiter.take(visitorOf(c))) return c.json({ error: "too many requests" }, 429);
      await next();
    };
  const body = (kb: number) =>
    bodyLimit({
      maxSize: kb * 1024,
      onError: (c) => c.json({ error: "too large" }, 413),
    });
  const json = (c: Context) => c.req.json().catch(() => undefined) as Promise<unknown>;

  v1.get("/status", (c) => {
    if (!ask) return c.json({ error: "no facts here" }, 503);
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ area: ask.area, model: ask.reader.hasModel } satisfies AskStatus);
  });

  // what the kinds of places are called: the app itself has names for the common ones only
  v1.get("/kinds/:language", (c) => {
    const names = Object.entries(KIND_NAMES).find(([l]) => l === c.req.param("language"))?.[1];
    if (!names) return c.json({ error: "no such language" }, 404);
    c.header("Cache-Control", "public, max-age=86400");
    return c.json(names);
  });

  v1.post("/parse", limited(limits.parse), body(16), async (c) => {
    if (!ask) return c.json({ error: "no facts here" }, 503);
    const r = (await json(c)) as Record<string, unknown> | undefined;
    const question = typeof r?.question === "string" ? r.question.trim() : "";
    const previous = r?.previous == null ? undefined : readQuery(r.previous);
    if (!question || question.length > ASK_QUESTION_MAX || (r?.previous != null && !previous))
      return c.json({ error: "no question" }, 400);
    return c.json(
      await ask.reader.read(
        { question, ...(previous ? { previous } : {}), model: r?.model === true },
        visitorOf(c),
      ),
    );
  });

  v1.post("/answer", limited(limits.answer), body(200), async (c) => {
    if (!ask) return c.json({ error: "no facts here" }, 503);
    const request = readAnswerRequest(await json(c));
    if (!request) return c.json({ error: "no query" }, 400);
    // an outing with five stops is five questions' work
    for (const _ of request.query.stops.slice(1))
      if (!limits.answer.take(visitorOf(c))) return c.json({ error: "too many requests" }, 429);
    return c.json(ask.engine.answer(request, clock()));
  });
  // (last: Hono copies the routes there are)
  app.route("/v1", v1);
  return app;
}
