/** Questions to a worker by number, so that one can be given up while others go on. */

/** Without a question: that the one of this number isn't wanted any more. */
type ToWorker<Question> = { id: number; question?: Question };
type FromWorker<Answer> = { id: number } & ({ answer: Answer } | { error: string });

/** The page's side. */
export class Asker<Question, Answer> {
  /** Made at the first question, and anew at the next one after it failed (no connection). */
  private worker: Worker | undefined;
  private readonly waiting = new Map<number, (answer: FromWorker<Answer>) => void>();
  private last = 0;
  private readonly make: () => Worker;

  constructor(make: () => Worker) {
    this.make = make;
  }

  private start() {
    const worker = this.make();
    worker.onmessage = ({ data }: MessageEvent<FromWorker<Answer>>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = undefined;
      for (const [id, answer] of this.waiting) answer({ id, error: "The worker failed" });
      this.waiting.clear();
    };
    return worker;
  }

  /** Rejects with the worker's error, and as `fetch` does when the signal aborts. */
  ask(question: Question, signal: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const id = ++this.last;
      const abort = () => {
        this.waiting.delete(id);
        this.send({ id });
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      this.waiting.set(id, (answer) => {
        signal.removeEventListener("abort", abort);
        if ("error" in answer) reject(new Error(answer.error));
        else resolve(answer.answer);
      });
      this.send({ id, question });
    });
  }

  private send(message: ToWorker<Question>) {
    this.worker ??= this.start();
    this.worker.postMessage(message);
  }
}

/** The worker's side. */
export function answerQuestions<Question, Answer>(
  ask: (question: Question, signal: AbortSignal) => Promise<Answer>,
) {
  const running = new Map<number, AbortController>();
  self.onmessage = async ({ data: { id, question } }: MessageEvent<ToWorker<Question>>) => {
    if (question === undefined) return running.get(id)?.abort();
    const controller = new AbortController();
    running.set(id, controller);
    const answer: FromWorker<Answer> = await ask(question, controller.signal).then(
      (answer) => ({ id, answer }),
      (error) => ({ id, error: String(error) }),
    );
    running.delete(id);
    self.postMessage(answer);
  };
}
