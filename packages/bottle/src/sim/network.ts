import type { Kernel, Owner } from "./kernel.ts";
import type { Random } from "./random.ts";

/** A request on the wire. */
export interface WireRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
  /** Who asks: the name of a process. */
  from: string;
}

export interface WireResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  /** The connection breaks after this many bytes of the body. */
  cutAt?: number;
}

export type Handler = (request: WireRequest) => WireResponse | Promise<WireResponse>;

interface Server {
  owner: Owner;
  handler: Handler;
}

/** What goes wrong with one request. */
export type Fault =
  | { kind: "refused" }
  /** The server got it, the answer never arrives: the connection breaks. */
  | { kind: "reset" }
  /** Nothing comes back at all. */
  | { kind: "silent" }
  | { kind: "slow"; ms: number }
  | { kind: "answer"; response: WireResponse };

export class NetworkError extends Error {
  readonly code: string;
  constructor(code: string, to: string) {
    super(`${code} ${to}`);
    this.code = code;
  }
}

/**
 * The bottle's network: names (`http://traffic:8090`) lead to handlers, a request takes as long
 * as the seed says, and `fault` decides which ones fail. No sockets.
 */
export class Network {
  private readonly kernel: Kernel;
  private readonly random: Random;
  private readonly servers = new Map<string, Server>();
  /** Median one-way time by the asking process, in ms. */
  readonly distance = new Map<string, number>();
  fault: (request: WireRequest, host: string) => Fault | undefined = () => undefined;
  /** Every request and what came back, for the rules that look at all of them. */
  seen: (request: WireRequest, answer: WireResponse | NetworkError) => void = () => {};

  constructor(kernel: Kernel) {
    this.kernel = kernel;
    this.random = kernel.random.fork("network");
  }

  listen(host: string, owner: Owner, handler: Handler): () => void {
    const server = { owner, handler };
    this.servers.set(host, server);
    return () => {
      if (this.servers.get(host) === server) this.servers.delete(host);
    };
  }

  /** Sends a request; `answer` is called once, as an event of the asking process. */
  send(
    request: WireRequest,
    owner: Owner,
    answer: (result: WireResponse | NetworkError) => void,
  ): void {
    const host = new URL(request.url).host;
    const path = request.url.slice(request.url.indexOf(host) + host.length);
    const label = `${request.method} ${host}${path.length > 80 ? `${path.slice(0, 80)}…` : path}`;
    const wire = () => this.random.latency(this.distance.get(request.from) ?? 0.4);
    let done = false;
    const back = (result: WireResponse | NetworkError, ms = wire()) => {
      if (done) return;
      done = true;
      const size =
        result instanceof NetworkError ? result.code : `${result.status} ${result.body.length}b`;
      this.kernel.after(ms, owner, `← ${label} ${size}`, () => {
        this.seen(request, result);
        answer(result);
      });
    };
    const fault = this.fault(request, host);
    if (fault?.kind === "silent") {
      // Node (and Chrome) give up on an answer that hasn't begun after five minutes
      back(new NetworkError("UND_ERR_HEADERS_TIMEOUT", host), 300_000);
      return;
    }
    if (fault?.kind === "refused") {
      back(new NetworkError("ECONNREFUSED", host));
      return;
    }
    if (fault?.kind === "answer") {
      back(fault.response);
      return;
    }
    const extra = fault?.kind === "slow" ? fault.ms : 0;
    // to the server's side as an event of the network, as the asker may die meanwhile
    this.kernel.after(wire() + extra, this.wire, `→ ${label}`, () => {
      const server = this.servers.get(host);
      if (!server?.owner.alive) return back(new NetworkError("ECONNREFUSED", host));
      this.kernel.after(0, server.owner, `serves ${label}`, async () => {
        // a server that dies while it works: the connection breaks
        this.working.set(back, { server: server.owner, host });
        try {
          const response = await server.handler(request);
          if (fault?.kind === "reset") back(new NetworkError("ECONNRESET", host));
          else back(response);
        } catch (error) {
          back(new NetworkError("ECONNRESET", `${host} (${(error as Error).message})`));
        } finally {
          this.working.delete(back);
        }
      });
    });
  }

  /** The packets themselves: nobody's process. */
  private readonly wire: Owner = {
    name: "wire",
    alive: true,
    failed(error) {
      throw error;
    },
  };
  private readonly working = new Map<
    (result: NetworkError) => void,
    { server: Owner; host: string }
  >();

  /** A process died: whoever waits for its answer gets a broken connection. */
  dropped(owner: Owner): void {
    for (const [back, work] of [...this.working])
      if (work.server === owner) {
        this.working.delete(back);
        back(new NetworkError("ECONNRESET", work.host));
      }
    for (const [host, server] of [...this.servers])
      if (server.owner === owner) this.servers.delete(host);
  }
}
