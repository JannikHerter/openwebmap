// Notes every host a service contacts, for docs/data-sources/hosts.md. Loaded before the service:
//
//   cd apps/places && HOSTS_OUT=/tmp/hosts.txt PLACES_PORT=18991 PLACES_CACHE_DIR="$(mktemp -d)" \
//     node --import ../../scripts/dev/record-hosts.ts src/main.ts
//
// then use it for a minute (a place card, aerial photos, …). Traffic: TRAFFIC_TAR=off and a
// TRAFFIC_STATE_DIR of its own.

import { subscribe } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";

const out = process.env.HOSTS_OUT;
if (!out) throw new Error("HOSTS_OUT=<file> is missing");
const seen = new Set<string>();
const note = (host: string) => {
  if (seen.has(host)) return;
  seen.add(host);
  appendFileSync(out, `${host}\n`);
};
// fetch, each redirect too
subscribe("undici:request:create", (message) =>
  note(new URL(String((message as { request: { origin: unknown } }).request.origin)).host),
);
// node:http and node:https
subscribe("http.client.request.start", (message) =>
  note((message as { request: { host: string } }).request.host),
);
