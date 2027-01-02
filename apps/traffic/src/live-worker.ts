import { parentPort, workerData } from "node:worker_threads";
import { SourceSpeeds, type SpeedTable } from "./edge-speeds.ts";
import { type LiveTrafficStatus, LiveTrafficWriter } from "./live-traffic.ts";
import { LockHeldError } from "./writer-lock.ts";

/**
 * The thread that owns traffic.tar: started by `LiveTrafficThread`, never by hand. It keeps
 * every source's current speeds, merges them and writes them (`LiveTrafficWriter`). Requests
 * are answered in the order they arrive.
 */
export interface LiveWorkerData {
  tarPath: string;
  tilesPath: string;
  /** The sources' ids, in the order that decides between two equal speeds. */
  sources: string[];
}

export type LiveRequest = { id: number } & (
  | { do: "init" | "fileReplaced" | "reopen" | "write" | "shutdown" }
  | { do: "set"; source: string; speeds: SpeedTable }
  | { do: "drop"; source: string }
);

export interface LiveReply {
  id: number;
  status: LiveTrafficStatus;
  /** `write`: edges with live speeds and slots changed. */
  written?: { edges: number; changed: number };
  replaced?: boolean;
  /** `init`: another service owns the archive. */
  lockHeld?: string;
}

const port = parentPort;
if (!port) throw new Error("live-worker.ts is started by LiveTrafficThread");
const { tarPath, tilesPath, sources } = workerData as LiveWorkerData;
const writer = new LiveTrafficWriter(tarPath, tilesPath);
const speeds = new SourceSpeeds(sources);

const heartbeat = setInterval(() => writer.heartbeat(), 30_000);

port.on("message", (request: LiveRequest) => {
  const reply: LiveReply = { id: request.id, status: writer.status };
  switch (request.do) {
    case "init":
      try {
        writer.init();
      } catch (err) {
        if (!(err instanceof LockHeldError)) throw err;
        reply.lockHeld = err.message;
      }
      break;
    case "set":
      speeds.set(request.source, request.speeds);
      break;
    case "drop":
      speeds.delete(request.source);
      break;
    case "write": {
      const merged = speeds.merged();
      reply.written = { edges: merged.ids.length, changed: writer.apply(merged) };
      // Only a completed write counts. A poll can finish while an earlier write is in flight.
      if (
        writer.status.lastWriteAt &&
        !writer.status.error &&
        !writer.status.shortcutIndexError &&
        writer.status.edgesWithTraffic === merged.ids.length &&
        !writer.fileReplaced()
      )
        writer.status.missingSources = speeds.missing();
      else delete writer.status.missingSources;
      break;
    }
    case "fileReplaced":
      reply.replaced = writer.fileReplaced();
      if (reply.replaced) delete writer.status.missingSources;
      break;
    case "reopen":
      // the ids in these speeds belong to the graph that is gone
      speeds.clear();
      writer.reopen();
      break;
    case "shutdown":
      delete writer.status.missingSources;
      clearInterval(heartbeat);
      writer.clearAll();
      writer.close();
      break;
  }
  port.postMessage(reply);
  if (request.do === "shutdown") port.close();
});
