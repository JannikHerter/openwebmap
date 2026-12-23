/** How long work may run before requests and timers get a turn. */
const MAX_TURN_MS = 10;

let since = performance.now();
let pause: Promise<void> | undefined;

/**
 * Call it between the items of a long loop: undefined to go on, or, when the loop has held the
 * event loop for `MAX_TURN_MS`, a promise to wait for. `await` alone doesn't help: a loop over
 * items that are all in memory never lets the event loop turn. Loops that run side by side
 * wait for the same promise and go on in the order they came, so their results keep theirs.
 */
export function breathe(): Promise<void> | undefined {
  if (!pause && performance.now() - since >= MAX_TURN_MS)
    pause = new Promise((resolve) =>
      setImmediate(() => {
        pause = undefined;
        since = performance.now();
        resolve();
      }),
    );
  return pause;
}
