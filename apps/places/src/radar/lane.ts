/** Lets other requests go first. */
export const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Runs big jobs one after the other: only one at a time holds its buffers. */
export class Lane {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.last.then(job);
    this.last = p.catch(() => {});
    return p;
  }
}
