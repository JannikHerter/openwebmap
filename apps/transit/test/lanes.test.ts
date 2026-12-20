import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server.ts";
import { Valhalla } from "../src/valhalla.ts";
import { FakeMotis } from "./fakes.ts";

const trace = {
  encoded_polyline: "otbdaB}xubL_@?",
  shape_match: "walk_or_snap",
  costing: "auto",
  format: "osrm",
  directions_options: { language: "de-DE" },
};

function service(fetch: typeof globalThis.fetch) {
  const app = createApp({
    valhalla: new Valhalla({ baseUrl: "http://router", walkSpeed: 1.2, bikeSpeed: 4.2, fetch }),
    motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
    maxPrePostS: 1800,
    maxDirectS: 7200,
  });
  return (body: unknown = trace, signal?: AbortSignal) =>
    app.request("/trace_route?ignored=yes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-ip": "203.0.113.1" },
      body: JSON.stringify(body),
      signal,
    });
}

describe("lane guidance", () => {
  const bare = { location: [6.918302, 50.951226] };
  const turn = {
    ...bare,
    lanes: [
      { indications: ["left"], valid: false },
      { indications: ["straight", "right"], valid: true, valid_indication: "right", active: true },
    ],
  };
  const other = {
    location: [6.918307, 50.951231],
    lanes: [{ indications: ["left"], valid: true }],
  };

  it("keeps every first intersection in order, even a repeated location or a step without lanes", async () => {
    const step = (first: typeof bare) => ({
      name: "A 3",
      intersections: [{ ...first, bearings: [10, 90] }, turn],
    });
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({
        code: "Ok",
        tracepoints: [null],
        matchings: [
          { legs: [{ steps: [step(bare), step(turn)] }, { steps: [step(other)] }] },
          { legs: [{ steps: [step(turn)] }] },
        ],
      }),
    );
    const response = await service(fetch)();
    expect(await response.json()).toEqual({
      code: "Ok",
      matchings: [
        {
          legs: [
            { steps: [{ intersections: [bare] }, { intersections: [turn] }] },
            { steps: [{ intersections: [other] }] },
          ],
        },
        { legs: [{ steps: [{ intersections: [turn] }] }] },
      ],
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("http://router/trace_route", {
      method: "POST",
      headers: { "content-type": "application/json", "accept-encoding": "identity" },
      body: JSON.stringify(trace),
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("leaves Valhalla errors and the decision to retry with map_snap to the client", async () => {
    const error = '{"error_code":443,"error":"Exact route match failed"}';
    const fetch = vi.fn(async () => new Response(error, { status: 400 }));
    const post = service(fetch);
    for (const shape_match of ["walk_or_snap", "map_snap"]) {
      const res = await post({ ...trace, shape_match, costing: "motor_scooter" });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe(error);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not turn a malformed match into a valid one by dropping a bad intersection", async () => {
    const steps = [{ intersections: [turn, { ...bare, lanes: [{ valid: "true" }] }] }];
    const raw = JSON.stringify({ code: "Ok", matchings: [{ legs: [{ steps }] }] });
    expect(await (await service(async () => new Response(raw))()).text()).toBe(raw);
  });

  it("accepts only the bounded lane request, never arbitrary Valhalla options", async () => {
    const fetch = vi.fn(async () => Response.json({}));
    const post = service(fetch);
    for (const extra of [
      { shape: [] },
      { encoded_polyline: "invalid polyline" },
      { shape_match: "edge_walk" },
      { format: "json" },
      { costing: "multimodal" },
      { directions_options: { language: "fr-FR", units: "miles" } },
    ]) {
      expect((await post({ ...trace, ...extra })).status).toBe(400);
    }
    expect((await post({ ...trace, encoded_polyline: "?".repeat(256 * 1024) })).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("cancels a response that exceeds the limit, even without Content-Length", async () => {
    const cancel = vi.fn();
    const post = service(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(64 * 1024));
            },
            cancel,
          }),
        ),
    );
    expect((await post()).status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("passes large traces through without parsing, up to the phone's limit", async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024 + 1);
    const answer = (length: number) =>
      new Response(bytes, { headers: { "content-length": String(length) } });
    const res = await service(async () => answer(bytes.length))();
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBe(bytes.length);
    expect((await service(async () => answer(17 * 1024 * 1024))()).status).toBe(502);
  });

  it("aborts the trace when the navigation request goes away", async () => {
    const controller = new AbortController();
    let upstream: AbortSignal | undefined;
    const post = service(async (_url, init) => {
      upstream = init?.signal ?? undefined;
      controller.abort();
      throw controller.signal.reason;
    });
    expect((await post(trace, controller.signal)).status).toBe(499);
    expect(upstream?.aborted).toBe(true);
  });

  it("only lets the gateway handle overflow when no trace has started", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn(async () => {
      await wait;
      return Response.json({ error: "router unavailable" }, { status: 503 });
    });
    const post = service(fetch);
    const requests = Array.from({ length: 13 }, () => post());
    const declined = await Promise.race(requests);
    release();
    expect(declined.status).toBe(503);
    expect(declined.headers.get("x-owm-trace-declined")).toBe("1");
    const answers = await Promise.all(requests);
    expect(fetch).toHaveBeenCalledTimes(12);
    for (const res of answers.filter((r) => r !== declined)) {
      expect(res.status).toBe(503);
      expect(res.headers.has("x-owm-trace-declined")).toBe(false);
    }
  });
});
