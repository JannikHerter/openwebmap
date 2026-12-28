let turn: Promise<unknown> = Promise.resolve();

/**
 * One download and parse at a time over all feeds that come as whole files: two big ones at once
 * (France 133 MB, the German register 60 MB) add their peaks. The OCPDB and Eco-Movement don't wait
 * here: they read page by page, with a minute or two between the pages.
 */
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = turn.then(job);
  turn = next.catch(() => {});
  return next;
}
