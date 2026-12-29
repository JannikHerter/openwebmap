// Föli has its own route ids, one-based visit numbers and local stop codes.
// Fintraffic assigns different ids, even between two imports of the same line.
import { field } from "./gtfs-rt.ts";
import type { FoliRun, RtIndex } from "./rt-calls.ts";

const decoder = new TextDecoder("utf-8", { fatal: true });

/** Local GTFS id → pair of names, to look up in the national import. */
export function foliRoutes(raw: Uint8Array) {
  const rows = JSON.parse(decoder.decode(raw));
  if (!Array.isArray(rows)) throw new Error("expected Föli routes");
  const routes = new Map<string, string>();
  for (const r of rows) {
    // Agency 1 in Föli's own GTFS. Other local agencies also publish here.
    if (r?.agency_id !== "1" || r.route_type !== 3 || !r.route_short_name || !r.route_long_name)
      continue;
    if (routes.has(r.route_id)) throw new Error("duplicate Föli route");
    routes.set(r.route_id, JSON.stringify([r.route_short_name, r.route_long_name]));
  }
  if (!routes.size) throw new Error("no Föli routes");
  return routes;
}

function fresh(time: number, now: number) {
  return Number.isSafeInteger(time) && time >= now - 90 && time <= now + 5;
}

const header = (at: number) => field(1, [field(1, "2.0"), field(3, at)]);

interface Message {
  message_id: number;
  isactive: boolean;
  channel_gtfsrt: boolean;
  affected_routes: string[];
  affected_stops: string[];
  repeat: [number, number][];
  header?: string;
  message: string;
  information?: string;
  translations?: Record<string, Pick<Message, "header" | "message" | "information">>;
}

function notices(messages: Message[], now: number, route: (id: string) => string | undefined) {
  const out: Buffer[] = [];
  for (const m of messages) {
    if (
      m?.isactive !== true ||
      m.channel_gtfsrt !== true ||
      !Number.isSafeInteger(m.message_id) ||
      !Array.isArray(m.affected_routes) ||
      !Array.isArray(m.affected_stops) ||
      m.affected_stops.length ||
      !Array.isArray(m.repeat) ||
      typeof m.message !== "string" ||
      !m.message.trim()
    )
      continue;
    const period = m.repeat.find(
      (p) =>
        Array.isArray(p) &&
        Number.isSafeInteger(p[0]) &&
        Number.isSafeInteger(p[1]) &&
        p[0] > 0 &&
        p[0] <= now &&
        now < p[1],
    );
    const targets = new Set(m.affected_routes.map(route).filter((r): r is string => !!r));
    if (!period || !targets.size) continue;
    const title: Buffer[] = [],
      text: Buffer[] = [];
    for (const [lang, row] of [
      ["fi", m],
      ["sv", m.translations?.sv_FI],
      ["en", m.translations?.en_GB],
    ] as const) {
      if (typeof row?.message !== "string" || !row.message.trim()) continue;
      const translated = (s: string) => field(1, [field(1, s), field(2, lang)]);
      const heading = typeof row.header === "string" && row.header.trim();
      title.push(translated(heading || row.message));
      const body = [heading && row.message, typeof row.information === "string" && row.information]
        .filter(Boolean)
        .join("\n\n");
      if (body) text.push(translated(body));
    }
    const alert = [
      field(1, [field(1, period[0]), field(2, period[1])]),
      ...Array.from(targets, (id) => field(5, field(2, id))),
      field(10, title),
    ];
    if (text.length) alert.push(field(11, text));
    out.push(field(2, [field(1, String(m.message_id)), field(5, alert)]));
  }
  return out;
}

interface Call {
  visitnumber: number;
  stoppointref: string;
  aimedarrivaltime: number;
  aimeddeparturetime: number;
  expectedarrivaltime: number;
  expecteddeparturetime: number;
}

type Vehicle = {
  monitored: boolean;
  recordedattime: number;
  validuntiltime: number;
  publishedlinename: string;
  originref: string;
  originaimeddeparturetime: number;
  destinationref: string;
  destinationaimedarrivaltime: number;
  __routeref: string;
  __directionid: string;
  onwardcalls?: Call[];
} & { [K in keyof Call as `next_${K}`]: Call[K] };

/** Check the whole suffix, including the terminal, before emitting any part of it. */
function update(v: Vehicle, run: FoliRun, now: number) {
  const last = run.calls.at(-1);
  if (
    !last ||
    !["0", "1"].includes(v.__directionid) ||
    run.direction !== v.__directionid ||
    v.destinationref !== last[2] ||
    v.destinationaimedarrivaltime !== last[3] ||
    !Number.isSafeInteger(v.next_visitnumber) ||
    v.next_visitnumber < 1 ||
    (v.onwardcalls !== undefined && !Array.isArray(v.onwardcalls)) ||
    v.next_visitnumber + (v.onwardcalls?.length ?? 0) !== run.calls.length
  )
    return;
  const calls = [
    {
      visitnumber: v.next_visitnumber,
      stoppointref: v.next_stoppointref,
      aimedarrivaltime: v.next_aimedarrivaltime,
      aimeddeparturetime: v.next_aimeddeparturetime,
      expectedarrivaltime: v.next_expectedarrivaltime,
      expecteddeparturetime: v.next_expecteddeparturetime,
    },
    ...(v.onwardcalls ?? []),
  ];
  const parts = [field(1, [field(1, run.trip), field(3, run.date), field(5, run.route)])];
  let previous = now - 300;
  for (const [i, c] of calls.entries()) {
    const scheduled = run.calls[v.next_visitnumber - 1 + i];
    if (!scheduled || c?.visitnumber !== v.next_visitnumber + i) return;
    const [seq, stop, code, arr, dep] = scheduled;
    const arrival = c.expectedarrivaltime,
      departure = c.expecteddeparturetime;
    if (
      c.stoppointref !== code ||
      c.aimedarrivaltime !== arr ||
      c.aimeddeparturetime !== dep ||
      !Number.isSafeInteger(arrival) ||
      !Number.isSafeInteger(departure) ||
      arrival < previous ||
      departure < arrival ||
      arrival < arr - 300 ||
      arrival > arr + 3600 ||
      departure < dep - 300 ||
      departure > dep + 3600
    )
      return;
    previous = departure;
    // MOTIS truncates to minutes. A rounded delay on a rounded schedule can put
    // a bus a minute early. Preserve the publisher’s absolute prediction instead.
    const fields = [field(1, seq), field(4, stop)];
    if (c.visitnumber > 1) fields.push(field(2, field(2, arrival)));
    if (c.visitnumber < run.calls.length) fields.push(field(3, field(2, departure)));
    parts.push(field(2, fields));
    if (i === calls.length - 1 && arrival <= now) return;
  }
  return field(2, [field(1, run.trip), field(3, [...parts, field(4, v.recordedattime)])]);
}

export function foli(
  raw: Uint8Array,
  alerts: boolean,
  now: number,
  index: RtIndex,
  feed: string,
  routes: Map<string, string>,
) {
  const data = JSON.parse(decoder.decode(raw));
  if (!fresh(data?.servertime, now)) throw new Error("stale Föli response");
  const route = (id: string) => {
    const names = routes.get(id);
    return names ? index.route(feed, names) : undefined;
  };
  if (alerts) {
    if (!Array.isArray(data.messages)) throw new Error("expected Föli messages");
    return {
      body: Buffer.concat([header(data.servertime), ...notices(data.messages, now, route)]),
      expires: data.servertime + 90,
    };
  }
  const vm = data.result;
  if (
    data.sys !== "VM" ||
    data.status !== "OK" ||
    vm?.status !== true ||
    vm.moredata !== false ||
    !fresh(vm.responsetimestamp, now) ||
    !vm.vehicles ||
    typeof vm.vehicles !== "object" ||
    Array.isArray(vm.vehicles)
  )
    throw new Error("expected fresh Föli vehicles");
  const trips = new Map<string, Buffer | undefined>();
  let expires = vm.responsetimestamp + 90;
  for (const v of Object.values<Vehicle>(vm.vehicles)) {
    if (
      v?.monitored !== true ||
      !fresh(v.recordedattime, now) ||
      !Number.isSafeInteger(v.validuntiltime) ||
      v.validuntiltime <= now ||
      typeof v.publishedlinename !== "string" ||
      typeof v.originref !== "string" ||
      !Number.isSafeInteger(v.originaimeddeparturetime) ||
      v.originaimeddeparturetime > now + 1800
    )
      continue;
    const run = index.foli?.(feed, v.publishedlinename, v.originref, v.originaimeddeparturetime);
    if (!run || run.route !== route(v.__routeref)) continue;
    // Two vehicles claiming the same trip are not independent predictions.
    const entity = trips.has(run.trip) ? undefined : update(v, run, now);
    trips.set(run.trip, entity);
    if (entity) expires = Math.min(expires, v.validuntiltime, v.recordedattime + 90);
  }
  return {
    body: Buffer.concat([
      header(vm.responsetimestamp),
      ...Array.from(trips.values()).filter((e): e is Buffer => !!e),
    ]),
    expires,
  };
}
