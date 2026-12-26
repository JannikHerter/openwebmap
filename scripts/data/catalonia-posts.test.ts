import { expect, it } from "vitest";
import { packPosts, postsOf } from "./catalonia-posts.ts";

const member = (id: string, at: string, km: string) =>
  `<wfs:member><tn:MarkerPost><gml:pos>${at}</gml:pos><tn:location uom="km">${km}</tn:location>` +
  `<net:element xlink:href="#${id}"/></tn:MarkerPost></wfs:member>`;

it("writes a line per route: the middle of a dual carriageway's two posts, then the steps", () => {
  const posts = postsOf(
    [
      member("TN-RO_ROAD_VIAL_A1", "41.01 2.0002", "11.0"),
      member("TN-RO_ROAD_VIAL_A1", "41 2", "10.0"),
      member("TN-RO_ROAD_VIAL_A1", "41.01 2.0004", "11.0"),
      // the same kilometre in two places: one of them is wrong
      member("TN-RO_ROAD_VIAL_A1", "41.02 2", "12.0"),
      member("TN-RO_ROAD_VIAL_A1", "41.05 2", "12.0"),
      member("TN-RO_ROAD_VIAL_A1", "41.03 2", "13.0"),
      // a railway, and a route with a single post
      member("TN_RAIL_FFCC_B2", "41 2", "1.0"),
      member("TN-RO_ROAD_VIAL_C3", "41 2", "1.0"),
    ].join(""),
  );
  expect(posts).toHaveLength(7);
  expect(packPosts(posts)).toEqual(["10 200000 4100000 1 30 1000 2 -30 2000"]);
});
