/**
 * Temporary: a bare connection to a browser. Playwright puts listeners of its own on every page
 * (a blocking `touchstart` on window), and then a touch waits for a busy page.
 */
export async function connect(port: number) {
  const { webSocketDebuggerUrl } = (await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r) => socket.addEventListener("open", r));
  let ids = 0;
  // biome-ignore lint/suspicious/noExplicitAny: whatever the protocol answers
  type Any = any;
  const waiting = new Map<number, [(v: Any) => void, (e: Error) => void]>();
  const handlers = new Set<(method: string, params: Any) => void>();
  socket.addEventListener("message", ({ data }) => {
    const m = JSON.parse(String(data));
    const w = waiting.get(m.id);
    if (w) {
      waiting.delete(m.id);
      if (m.error) w[1](new Error(m.error.message));
      else w[0](m.result);
    } else if (m.method) for (const h of handlers) h(m.method, m.params);
  });
  const sender =
    (sessionId?: string) =>
    (method: string, params: object = {}): Promise<Any> =>
      new Promise((resolve, reject) => {
        const id = ++ids;
        waiting.set(id, [resolve, reject]);
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
  const browser = sender();
  return {
    browser,
    on: (h: (method: string, params: Any) => void) => handlers.add(h),
    async page() {
      const { targetInfos } = await browser("Target.getTargets");
      const target = targetInfos.find((t: Any) => t.type === "page");
      const { sessionId } = await browser("Target.attachToTarget", {
        targetId: target.targetId,
        flatten: true,
      });
      const send = sender(sessionId);
      const evaluate = async (expression: string) => {
        const { result, exceptionDetails } = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
        return result.value;
      };
      const until = async (expression: string, ms = 60_000) => {
        for (const end = Date.now() + ms; Date.now() < end; ) {
          if (await evaluate(expression).catch(() => false)) return;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error(`never: ${expression}`);
      };
      return { send, evaluate, until };
    },
    async trace(categories: string[]) {
      const events: Any[] = [];
      const done = new Promise<void>((r) => {
        handlers.add((method, params) => {
          if (method === "Tracing.dataCollected") for (const e of params.value) events.push(e);
          if (method === "Tracing.tracingComplete") r();
        });
      });
      await browser("Tracing.start", {
        traceConfig: { includedCategories: categories, excludedCategories: ["*"] },
      });
      return async () => {
        await browser("Tracing.end");
        await done;
        return events;
      };
    },
  };
}

/** During each long task of the page: did the map go on moving under the finger? */
// biome-ignore lint/suspicious/noExplicitAny: a trace event
export function report(t: any[], longer = 100) {
  const names = new Map(
    t.filter((e) => e.name === "thread_name").map((e) => [`${e.pid}/${e.tid}`, e.args.name]),
  );
  const t0 = t.reduce((m, e) => (e.ts > 0 && e.ts < m ? e.ts : m), Number.POSITIVE_INFINITY);
  const ms = (x: number) => Math.round((x - t0) / 1000);
  const at = (name: RegExp) =>
    t
      .filter((e) => name.test(e.name) && e.ph !== "E" && e.ph !== "e")
      .map((e) => ms(e.ts))
      .sort((a, b) => a - b);
  const draws = at(/^Display::DrawAndSwap$/);
  const scrolls = at(/^InputHandler::ScrollUpdate$/);
  console.log(
    `frames ${draws.length}, scroll updates ${scrolls.length}, asked the page at ${at(/FindScrollTargetOnMainThread/).join(" ")}, taken over at ${at(/^owm-shown$/).join()}`,
  );
  const asked = t.filter((e) => /FindScrollTarget|HandleGestureScrollBegin$/.test(e.name));
  for (const e of asked.slice(0, 12)) console.log(ms(e.ts), e.name, JSON.stringify(e.args));
  const answers = t.filter((e) => /^Allowed TouchAction$/.test(e.name));
  console.log(
    "touch answers",
    JSON.stringify(
      answers.reduce(
        (o, e) => {
          const k = JSON.stringify(e.args);
          o[k] = (o[k] ?? 0) + 1;
          return o;
        },
        {} as Record<string, number>,
      ),
    ),
  );
  for (const e of t) {
    if (names.get(`${e.pid}/${e.tid}`) !== "CrRendererMain") continue;
    if (!/RunTask/.test(e.name) || !(e.dur > longer * 1000)) continue;
    const [a, b] = [ms(e.ts), ms(e.ts + e.dur)];
    const within = (l: number[]) => l.filter((x) => x >= a && x <= b);
    const all = [a, ...within(draws), b];
    const gap = Math.max(...all.slice(1).map((x, i) => x - (all[i] as number)));
    console.log(
      `${a}-${b} (${b - a} ms): scroll updates ${within(scrolls).length}, frames ${all.length - 2}, longest gap ${gap} ms`,
    );
    const inside = t
      .filter((x) => x.pid === e.pid && x.tid === e.tid && x !== e && x.dur > (e.dur ?? 0) / 8)
      .filter((x) => x.ts >= e.ts && x.ts + x.dur <= e.ts + e.dur && !/RunTask/.test(x.name));
    for (const x of inside.slice(0, 8)) {
      const d = x.args?.data ?? {};
      console.log(
        `    ${Math.round(x.dur / 1000)} ms ${x.name} ${d.functionName ?? ""} ${String(d.url ?? "")
          .split("/")
          .pop()}:${d.lineNumber ?? ""}:${d.columnNumber ?? ""}`,
      );
    }
  }
}
export const CATEGORIES = [
  "input",
  "cc",
  "viz",
  "toplevel",
  "devtools.timeline",
  "blink.user_timing",
];
