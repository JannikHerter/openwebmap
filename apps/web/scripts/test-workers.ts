const GIB = 1024 ** 3;

/**
 * How many workers a run of the web tests may have. Several threads test at once on one machine,
 * so not what the processor could take, but what fits:
 *
 * - One per 3.5 GiB of the machine's memory: on the 16 GiB laptop (12 threads) 4 instead of 11.
 * - One less than there are free GiB now. A run needs about 0.35 GB and 0.3 GB more per worker,
 *   reached after some 15 s: the rest is for what other jobs that have just started still take.
 *   With a fixed number, five runs at once took 5 GB, and the laptop ran out of memory.
 *
 * Fewer workers do the same work, one after the other. No run waits for memory.
 */
export function testWorkers(memory: { total: number; free: number }): number {
  const { total, free } = memory;
  return Math.max(1, Math.floor(Math.min(total / 3.5, free - GIB) / GIB));
}
