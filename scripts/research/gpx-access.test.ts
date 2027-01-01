import { expect, it } from "vitest";
import { accessCandidates } from "./gpx-access.ts";

const way = {
  type: "way",
  id: 12,
  tags: { highway: "track", access: "agricultural", traffic_sign: "DE:250,1026-36" },
  geometry: [
    { lon: 9, lat: 48 },
    { lon: 9, lat: 48.001 },
  ],
};
const segment = (a: number, b: number) =>
  `<trkseg><trkpt lon="9" lat="${a}"/><trkpt lon="9" lat="${b}"/></trkseg>`;
const gpx = (segments: string) => `<gpx><trk>${segments}</trk></gpx>`;

it("reports sustained overlap in reverse with sign and walking route evidence", () => {
  const relation = {
    type: "relation",
    id: 42,
    tags: { route: "hiking", name: "Hill" },
    members: [{ type: "way", ref: 12 }],
  };
  expect(accessCandidates(gpx(segment(48.001, 48)), [way, relation])).toEqual([
    {
      way: "https://www.openstreetmap.org/way/12",
      overlapM: 110,
      access: "agricultural",
      signs: { traffic_sign: "DE:250,1026-36" },
      routes: ["Hill (relation/42)"],
    },
  ]);
});

it("does not connect GPX gaps or count a crossing as following a road", () => {
  expect(accessCandidates(gpx(segment(48, 48.0002) + segment(48.0008, 48.001)), [way])).toEqual([]);
  const crossing =
    '<trkseg><trkpt lat="48.0005" lon="8.99"/><trkpt lat="48.0005" lon="9.01"/></trkseg>';
  expect(accessCandidates(gpx(crossing), [way])).toEqual([]);
});

it("skips vehicle-only rules, explicit foot access and conditional restrictions", () => {
  const tags = [
    { vehicle: "agricultural" },
    { access: "forestry", foot: "yes" },
    { access: "agricultural", foot: "no" },
    { access: "forestry", "access:conditional": "no @ (winter)" },
  ];
  expect(
    accessCandidates(
      gpx(segment(48, 48.001)),
      tags.map((values) => ({ ...way, tags: { highway: "track", ...values } })),
    ),
  ).toEqual([]);
});
