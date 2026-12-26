import { createHash } from "node:crypto";
import type { TrafficEvent } from "@openwebmap/shared";
import { readItems, type Service } from "./service.ts";
import type { StreamWriter } from "./writer.ts";

/**
 * What is kept of a report: none of its texts (title, description, direction). Nothing is learned
 * from them, they are most of the bytes, and somebody wrote them by hand, maybe about a person.
 */
const KEPT = [
  ...["id", "kind", "road", "startsAt", "endsAt", "active", "blocking", "penalized", "notPlaced"],
  ...["averageSpeedKph", "delayMinutes", "maxSpeedKph", "measure", "cause", "rampOnly", "advisory"],
  ...["routable", "closedRoads", "geometry", "updatedAt"],
];

export type ArchivedEvent = Omit<TrafficEvent, "title" | "description" | "direction" | "source">;

const withoutTexts = (e: TrafficEvent) =>
  Object.fromEntries(
    Object.entries(e).filter(([k]) => KEPT.includes(k)),
  ) as unknown as ArchivedEvent;

/** A line of an `events` file: what is new or changed since the line before, and what is gone. */
export interface EventsLine {
  /** Unix time (s) of the poll. */
  t: number;
  events: ArchivedEvent[];
  gone: string[];
}

/** The same report apart from its update time, which some feeds change with every poll. */
const digest = (e: ArchivedEvent) =>
  createHash("sha1")
    .update(JSON.stringify({ ...e, updatedAt: "" }))
    .digest("base64")
    .slice(0, 12);

export class EventsRecorder {
  private readonly traffic: Service;
  private readonly source: string;
  private readonly writer: StreamWriter;
  private known = new Map<string, string>();
  private since = 0;

  constructor(traffic: Service, source: string, writer: StreamWriter) {
    this.traffic = traffic;
    this.source = source;
    this.writer = writer;
  }

  /** One round. True: the source answered (often there is nothing new to write). */
  async record(now: number): Promise<boolean> {
    const path = `/internal/archive/events/${this.source}?since=${this.since}`;
    const res = await this.traffic.get(path);
    if (!res) return false;
    const { at, batches } = await readItems<TrafficEvent>(res);
    const items: ArchivedEvent[] = [];
    for await (const reports of batches) items.push(...reports.map(withoutTexts));
    const begins = this.writer.begins(now);
    const before = begins ? new Map<string, string>() : this.known;
    const after = new Map(items.map((e) => [e.id, digest(e)]));
    const line: EventsLine = {
      t: Math.round(at / 1000),
      events: items.filter((e) => before.get(e.id) !== after.get(e.id)),
      gone: [...before.keys()].filter((id) => !after.has(id)),
    };
    if (begins || line.events.length || line.gone.length)
      if (!(await this.writer.append([line], now))) return false;
    this.known = after;
    this.since = at;
    return true;
  }
}
