import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesOf, linesOf } from "../src/reader.ts";
import type { Service } from "../src/service.ts";
import { Budget, type BudgetOptions, StreamWriter } from "../src/writer.ts";

export const T0 = Date.parse("2026-12-24T08:00:00Z");
export const MIN = 60_000;

export async function archive(opts: Partial<BudgetOptions> = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "owm-archive-"));
  const budget = new Budget({
    dir,
    maxBytes: 1e9,
    minFreeBytes: 0,
    free: async () => 1e12,
    ...opts,
  });
  await budget.init();
  return {
    dir,
    budget,
    writer: (stream: string, per?: "month") => new StreamWriter(join(dir, stream), budget, per),
    files: (stream: string) => filesOf(join(dir, stream)),
    /** The lines of each file of a stream. */
    async read<T>(stream: string): Promise<T[][]> {
      const out: T[][] = [];
      for (const file of await filesOf(join(dir, stream))) {
        const lines: T[] = [];
        for await (const line of linesOf(file)) lines.push(line as T);
        out.push(lines);
      }
      return out;
    },
  };
}

/** Answers with what `answers` has for the path (without its query) at that moment. */
export function fakeService(answers: Record<string, () => Response | undefined>) {
  const asked: string[] = [];
  const service: Service = {
    async get(path) {
      asked.push(path);
      return answers[path.split("?")[0] as string]?.();
    },
  };
  return { service, asked };
}

export const ndjson = (...lines: unknown[]) =>
  new Response([...lines, { end: true }].map((l) => `${JSON.stringify(l)}\n`).join(""));

// --- a small protobuf writer for GTFS-RT ----------------------------------------------------

type Field = [num: number, value: number | string | Field[]];

function varint(v: number): number[] {
  let n = BigInt.asUintN(64, BigInt(v));
  const out: number[] = [];
  do {
    out.push(Number(n & 0x7fn) | (n > 0x7fn ? 0x80 : 0));
    n >>= 7n;
  } while (n > 0n);
  return out;
}

function message(fields: Field[]): number[] {
  return fields.flatMap(([num, value]) => {
    if (typeof value === "number") return [...varint(num * 8), ...varint(value)];
    const bytes = typeof value === "string" ? [...Buffer.from(value)] : message(value);
    return [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
  });
}

export interface FakeStop {
  id?: string;
  seq?: number;
  arr?: [time: number, delay: number, uncertainty?: number];
  dep?: [time: number, delay: number];
  skipped?: true;
}

export function fakeFeed(
  at: number,
  trips: Array<{ trip: string; date?: string; rel?: number; said?: number; stops: FakeStop[] }>,
): Buffer {
  const event = ([time, delay, uncertainty]: [number, number, number?]): Field[] => [
    [1, delay],
    [2, time],
    ...(uncertainty === undefined ? [] : [[3, uncertainty] as Field]),
  ];
  return Buffer.from(
    message([
      [
        1,
        [
          [1, "2.0"],
          [3, at],
        ],
      ],
      ...trips.map(
        ({ trip, date = "20261224", rel = 0, said, stops }): Field => [
          2,
          [
            [1, `e-${trip}`],
            [
              3,
              [
                [
                  1,
                  [
                    [1, trip],
                    [3, date],
                    [4, rel],
                    [5, "line 1"],
                  ],
                ],
                ...stops.map(
                  (s): Field => [
                    2,
                    [
                      ...(s.seq === undefined ? [] : [[1, s.seq] as Field]),
                      ...(s.arr ? [[2, event(s.arr)] as Field] : []),
                      ...(s.dep ? [[3, event(s.dep)] as Field] : []),
                      ...(s.id === undefined ? [] : [[4, s.id] as Field]),
                      ...(s.skipped ? [[5, 1] as Field] : []),
                    ],
                  ],
                ),
                ...(said === undefined ? [] : [[4, said] as Field]),
                // the vehicle, which mustn't end up in the archive
                [
                  3,
                  [
                    [1, "bus-4711"],
                    [3, "B-XY 123"],
                  ],
                ],
              ],
            ],
          ],
        ],
      ),
    ]),
  );
}
