import type { SourceId } from "@openwebmap/shared";

/**
 * What is recorded of each traffic source: its speeds, its reports, or nothing where the licence
 * doesn't allow keeping the data or nobody has found out (docs/data-sources/archive.md). A new
 * source needs a line here, and somebody who has read its licence.
 */
export const TRAFFIC: Record<SourceId, "flow" | "events" | null> = {
  // no licence found
  autobahn: null,
  "ndw-speed": "flow",
  "ndw-traveltime": "flow",
  "ndw-closures": "events",
  "ndw-bridges": "events",
  cita: "events",
  verkeerscentrum: "events",
  gipod: "events",
  "bw-roadworks": "events",
  // "conditions of the RVWD" that nobody could show us yet
  "bw-incidents": null,
  hamburg: "events",
  "hamburg-flow": "flow",
  miv: "flow",
  "cita-flow": "flow",
  // CC BY on one page, a ban on reuse on another
  dgt: null,
  "bison-fute": "events",
  "bison-fute-flow": "flow",
  "bordeaux-flow": "flow",
  "rennes-flow": "flow",
  "strasbourg-flow": "flow",
  digitraffic: "events",
  "digitraffic-tms": "flow",
  eismoinfo: "events",
  "eismoinfo-flow": "flow",
  vegagerdin: "events",
  a22: "events",
  // the city publishes its own archive since 2017
  "barcelona-flow": null,
  // open licences, but nobody has read yet whether they let us keep the data
  berlin: null,
  "charente-maritime": null,
  zagreb: null,
  sct: null,
  saxony: null,
  brandenburg: null,
  "schleswig-holstein": null,
  "attiki-odos": null,
  "vegvesen-flow": null,
  "madrid-flow": null,
  bologna: null,
  copenhagen: null,
  dortmund: null,
  "madrid-works": null,
  paris: null,
  pch: null,
  salzburg: null,
  "south-tyrol": null,
  vegvesen: null,
  wales: null,
  zurich: null,
};
