/**
 * When is the browser done with what it was given? When every thread of its processes sleeps.
 * A thread that waits for a CPU counts as running, so the answer is the same on a busy machine,
 * it only takes longer.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";

const status = (path: string) => {
  try {
    return readFileSync(path, "latin1");
  } catch {
    return ""; // gone in the meantime
  }
};
/** The fields of /proc/<pid>/stat after the name, which may hold spaces and brackets. */
const fields = (stat: string) => stat.slice(stat.lastIndexOf(")") + 2).split(" ");

/** The process and all its descendants. */
export function processTree(root: number): number[] {
  const children = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    if (!pid) continue;
    const parent = Number(fields(status(`/proc/${pid}/stat`))[1]);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const tree: number[] = [];
  const add = (pid: number) => {
    tree.push(pid);
    for (const child of children.get(pid) ?? []) add(child);
  };
  add(root);
  return tree;
}

export const commandLine = (pid: number) => status(`/proc/${pid}/cmdline`).replaceAll("\0", " ");

interface Thread {
  path: string;
  /** open /proc files: its state, and its time on a CPU with how many times it got one */
  state: number;
  ran: number;
  last: string;
  /** at which look it had last run */
  active: number;
}

/** The threads of some processes, asked often: their files stay open. */
export class Threads {
  private readonly pids: number[];
  private threads: Thread[] = [];
  private looks = 0;
  private readonly buffer = Buffer.alloc(1024);

  constructor(pids: number[]) {
    this.pids = pids;
  }

  /** Whether none of them ran since the last call, and none runs or waits for a CPU or disk now. */
  still(): boolean {
    this.looks++;
    // those that ran lately answer it most of the time, without a look at the hundred others
    const lately = (t: Thread) => this.looks - t.active < 20;
    const [some, others] = [this.threads.filter(lately), this.threads.filter((t) => !lately(t))];
    if (this.haveRun(some) || this.haveRun(others) || !this.threads.length) {
      // only a thread that runs can start another one
      this.list();
      return false;
    }
    return this.threads.every(({ state }) => !/^[RD]$/.test(fields(this.read(state))[0] ?? ""));
  }

  close() {
    for (const thread of this.threads) this.forget(thread);
    this.threads = [];
  }

  private haveRun(threads: Thread[]): boolean {
    let any = false;
    for (const thread of threads) {
      const ran = this.read(thread.ran);
      if (ran === thread.last) continue;
      // it is gone, and another one may get its number
      if (!ran) thread.path = "";
      thread.last = ran;
      thread.active = this.looks;
      any = true;
    }
    return any;
  }

  private list() {
    const known = new Map(this.threads.map((t) => [t.path, t]));
    const now: Thread[] = [];
    for (const pid of this.pids)
      try {
        for (const tid of readdirSync(`/proc/${pid}/task`)) {
          const path = `/proc/${pid}/task/${tid}`;
          const thread = known.get(path) ?? this.meet(path);
          known.delete(path);
          if (thread) now.push(thread);
        }
      } catch {
        // the process is gone
      }
    for (const thread of known.values()) this.forget(thread);
    this.threads = now;
  }

  private meet(path: string): Thread | undefined {
    try {
      const state = openSync(`${path}/stat`, "r");
      try {
        const ran = openSync(`${path}/schedstat`, "r");
        return { path, state, ran, last: "", active: this.looks };
      } catch (e) {
        closeSync(state);
        throw e;
      }
    } catch {
      return; // gone in the meantime
    }
  }

  private forget({ state, ran }: Thread) {
    closeSync(state);
    closeSync(ran);
  }

  private read(file: number): string {
    try {
      return this.buffer.toString("latin1", 0, readSync(file, this.buffer, 0, 1024, 0));
    } catch {
      return "";
    }
  }
}
