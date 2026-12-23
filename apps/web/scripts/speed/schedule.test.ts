import { describe, expect, it } from "vitest";
import { Link } from "./link.ts";
import { NEVER } from "./page.ts";
import { Schedule } from "./schedule.ts";

const LIMIT = 10_000;
/** 100 ms to the first byte, 1000 bytes a ms, and a log of what was delivered when. */
function setup() {
  const schedule = new Schedule(new Link(100, 1_000_000));
  const log: string[] = [];
  const deliver = (name: string) => () => void log.push(`${name} ${Math.round(schedule.now)}`);
  return { schedule, log, deliver };
}

describe("Schedule", () => {
  it("lets a worker have its answer while the page is busy", () => {
    const { schedule, log, deliver } = setup();
    schedule.posted(0);
    schedule.send(0, "worker", deliver("tile"));
    // the page works until 500, the answer is there at 100
    schedule.ran(500, { "11": 1 });
    expect(schedule.next(NEVER, LIMIT)).toEqual({ page: false });
    expect(log).toEqual(["tile 500"]);
    // the worker decodes it for 50 ms, and the page gets it as soon as it has time
    schedule.ran(0, { "11": 50 });
    schedule.message(1, 0);
    expect(schedule.next(NEVER, LIMIT)).toEqual({ page: true, messages: [1] });
    expect(schedule.now).toBe(500);
    expect(schedule.waited).toEqual({ workers: 0, network: 0, timers: 0 });
  });

  it("gives the page a worker's message when that worker is done, not the slowest one", () => {
    const { schedule } = setup();
    schedule.posted(10);
    schedule.ran(20, { "11": 300, "12": 40 });
    schedule.message(1, 0);
    schedule.message(2, 1);
    expect(schedule.next(NEVER, LIMIT)).toEqual({ page: true, messages: [2] });
    expect(schedule.now).toBe(50);
    expect(schedule.next(NEVER, LIMIT)).toEqual({ page: true, messages: [1] });
    expect(schedule.now).toBe(310);
    expect(schedule.waited.workers).toBe(290);
  });

  it("queues what a busy worker gets", () => {
    const { schedule } = setup();
    schedule.posted(0);
    schedule.ran(0, { "11": 300 });
    schedule.next(100, LIMIT);
    schedule.posted(0);
    schedule.ran(0, { "11": 50 });
    schedule.message(1, 0);
    schedule.next(NEVER, LIMIT);
    expect(schedule.now).toBe(350);
  });

  it("takes a due timer before a later answer", () => {
    const { schedule, log, deliver } = setup();
    schedule.send(10_000, { after: 20 }, deliver("answer"));
    schedule.ran(30, {});
    expect(schedule.next(60, LIMIT)).toEqual({ page: true, messages: [] });
    expect(schedule.now).toBe(60);
    schedule.next(NEVER, LIMIT);
    // sent at 20, 100 to the first byte, 10 for the bytes
    expect(log).toEqual(["answer 130"]);
    expect(schedule.waited).toEqual({ workers: 0, network: 70, timers: 30 });
    expect(schedule.busy).toBe(false);
  });

  it("stops at the limit, and says when nothing is to come", () => {
    const { schedule } = setup();
    expect(schedule.next(NEVER, LIMIT)).toBeUndefined();
    expect(schedule.next(500, 200)).toEqual({ page: true, messages: [] });
    expect(schedule.now).toBe(200);
  });

  it("numbers the workers of a new page from the start", () => {
    const { schedule } = setup();
    schedule.ran(0, { "11": 100, "12": 100 });
    schedule.newPage();
    expect(schedule.busy).toBe(false);
    schedule.ran(0, { "11": 0, "12": 0, "13": 250 });
    schedule.message(1, 0);
    schedule.next(NEVER, LIMIT);
    expect(schedule.now).toBe(250);
  });
});
