import { EventEmitter, once } from "node:events";

/** Lets a test act when the nth call arrives, even if it arrived before the wait. */
export class Calls {
  private readonly events = new EventEmitter();
  count = 0;

  record() {
    this.count++;
    this.events.emit("call");
  }

  async waitFor(n = 1) {
    while (this.count < n) await once(this.events, "call");
  }
}
