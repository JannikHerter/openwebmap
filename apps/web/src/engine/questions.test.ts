import { expect, test } from "vitest";
import { Asker } from "./questions.ts";

type Message = { id: number; question?: string };

class FakeWorker {
  sent: Message[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  postMessage(message: Message) {
    this.sent.push(message);
  }
  terminate() {}
}

function asker() {
  const workers: FakeWorker[] = [];
  const asker = new Asker<string, string>(() => {
    workers.push(new FakeWorker());
    return workers.at(-1) as unknown as Worker;
  });
  return { asker, workers };
}
const never = new AbortController().signal;

test("each question gets its own answer, whichever comes first; one can be given up", async () => {
  const { asker: a, workers } = asker();
  const given = new AbortController();
  const answers = [a.ask("one", never), a.ask("two", given.signal), a.ask("three", never)];
  given.abort();
  await expect(answers[1]).rejects.toThrow(/abort/i);
  const [worker] = workers as [FakeWorker];
  expect(worker.sent.at(-1)).toEqual({ id: 2 });
  for (const id of [3, 2, 1]) worker.onmessage?.({ data: { id, answer: `answer ${id}` } });
  expect(await Promise.all([answers[0], answers[2]])).toEqual(["answer 1", "answer 3"]);
});

test("a worker that fails rejects what waits, the next question gets a new one", async () => {
  const { asker: a, workers } = asker();
  const waits = [a.ask("one", never), a.ask("two", never)];
  workers[0]?.onerror?.();
  for (const answer of waits) await expect(answer).rejects.toThrow("The worker failed");
  const again = a.ask("three", never);
  workers[1]?.onmessage?.({ data: { id: 3, answer: "yes" } });
  expect(await again).toBe("yes");
});

test("a browser that starts no worker: an error, and giving up later doesn't try again", async () => {
  let tries = 0;
  const a = new Asker<string, string>(() => {
    tries++;
    throw new Error("no worker");
  });
  const controller = new AbortController();
  await expect(a.ask("one", controller.signal)).rejects.toThrow("no worker");
  controller.abort();
  expect(tries).toBe(1);
});
