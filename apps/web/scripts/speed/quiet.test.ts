import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { processTree, Threads } from "./quiet.ts";

/** A process that answers each line with one, and does nothing in between. */
async function echo() {
  const child = spawn("cat", { stdio: ["pipe", "pipe", "inherit"] });
  const say = async () => {
    child.stdin.write("x\n");
    await once(child.stdout, "data");
  };
  await say();
  return { child, say };
}

// needs Linux's /proc, as the tool itself. A busy machine lets the process, and us, wait for a CPU
describe.runIf(process.platform === "linux")("Threads", { timeout: 60_000 }, () => {
  it("is still only when nothing ran since the last look", async () => {
    const { child, say } = await echo();
    const threads = new Threads([child.pid as number]);
    try {
      await expect.poll(() => threads.still(), { timeout: 20_000 }).toBe(true);
      await say();
      expect(threads.still()).toBe(false);
      await expect.poll(() => threads.still(), { timeout: 20_000 }).toBe(true);
    } finally {
      threads.close();
      child.kill();
    }
  });

  it("finds a process below its parent", async () => {
    const { child } = await echo();
    expect(processTree(process.pid)).toContain(child.pid);
    child.kill();
  });
});
