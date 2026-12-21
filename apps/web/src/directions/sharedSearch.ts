interface Search<T> {
  key: string;
  requested: number;
  answer: Promise<T>;
  waiting: number;
  done: boolean;
  controller: AbortController;
}

/**
 * The last search, shared by everyone who needs its answer: a tab shows its time, and opening
 * the tab shows its route. Each waits with a signal of their own, and the search is cancelled
 * once nobody waits for it any more.
 */
export class SharedSearch<T> {
  private last: Search<T> | undefined;
  private readonly recent: (requested: number, now: number) => boolean;

  constructor(recent: (requested: number, now: number) => boolean) {
    this.recent = recent;
  }

  /** The answer for `key`, from the search already made for it or else a new one. */
  ask(key: string, start: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.wait(this.find(key) ?? this.begin(key, start), signal);
  }

  /** The search already made for `key`, running or done. Its answer is handed out once. */
  take(
    key: string,
    signal?: AbortSignal,
  ): { requested: number; done: boolean; answer: Promise<T> } | undefined {
    const search = this.find(key);
    if (!search) return undefined;
    const answer = this.wait(search, signal).then((found) => {
      this.drop(search);
      return found;
    });
    return { requested: search.requested, done: search.done, answer };
  }

  /** Nobody can join or take the search any more. Those already waiting still get their answer. */
  forget() {
    this.last = undefined;
  }

  private find(key: string): Search<T> | undefined {
    const last = this.last;
    return last?.key === key && this.recent(last.requested, Date.now()) ? last : undefined;
  }

  private begin(key: string, start: (signal: AbortSignal) => Promise<T>): Search<T> {
    const controller = new AbortController();
    const answer = start(controller.signal);
    const search = { key, requested: Date.now(), answer, waiting: 0, done: false, controller };
    this.last = search;
    answer.then(
      () => {
        search.done = true;
      },
      () => this.drop(search),
    );
    return search;
  }

  private drop(search: Search<T>) {
    if (this.last === search) this.last = undefined;
  }

  private wait(search: Search<T>, signal?: AbortSignal): Promise<T> {
    search.waiting += 1;
    return new Promise((resolve, reject) => {
      const leave = () => {
        search.waiting -= 1;
        reject(signal?.reason);
        // Opening a tab lets go of its time and asks for its route in the same task (React
        // runs all cleanups of a render before its effects), so look again after that.
        queueMicrotask(() => {
          if (search.waiting || search.done) return;
          this.drop(search);
          search.controller.abort();
        });
      };
      if (signal?.aborted) leave();
      else signal?.addEventListener("abort", leave, { once: true });
      search.answer.then(resolve, reject);
    });
  }
}
