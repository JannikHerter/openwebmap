/**
 * The kilometre posts of the roads in and around Catalonia, for the traffic service: its reports
 * there say "C-17, km 33 to 28" and nothing about where that is (docs/data-sources/traffic.md).
 *
 *   node scripts/data/catalonia-posts.ts <page.xml> … > apps/traffic/src/sources/catalonia-posts.txt
 *
 * Input: Spain's transport network (IGR-RT, © Instituto Geográfico Nacional, CC BY 4.0 scne.es),
 * the marker posts as its download service gives them, 10,000 a page. It often answers 503, try
 * again later:
 *
 *   https://servicios.idee.es/wfs-inspire/transportes?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature
 *     &TYPENAMES=tn-ro:MarkerPost&BBOX=40.5,0.15,42.9,3.35,urn:ogc:def:crs:EPSG::4258
 *     &COUNT=10000&STARTINDEX=0 (then 10000)
 *
 * Output: a line per route, `<km> <lon> <lat>` of each post in turn (degrees × 100,000), every
 * number but the first three as the difference from the post before. The posts don't have the road's
 * number, only an id of the route.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Post {
  route: string;
  km: number;
  lon: number;
  lat: number;
}

/** A dual carriageway has a post on either side; further apart, one of the two is wrong. */
const PAIR_M = 100;

/** The posts of roads (the railways' are in the same file). */
export function postsOf(xml: string): Post[] {
  return xml.split("<wfs:member>").flatMap((member) => {
    const route = /ROAD_VIAL_(\w+)/.exec(member)?.[1];
    const at = /<gml:pos>(-?[\d.]+) (-?[\d.]+)/.exec(member);
    const km = /<tn:location uom="km">([\d.]+)</.exec(member)?.[1];
    if (!route || !at || !km || !Number.isInteger(Number(km))) return [];
    return { route, km: Number(km), lon: Number(at[2]), lat: Number(at[1]) };
  });
}

const apartM = (a: Post, b: Post) =>
  Math.hypot((a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111_200;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** One post per kilometre and route, between those of the two sides; one line per route. */
export function packPosts(posts: readonly Post[]): string[] {
  const routes = Map.groupBy(posts, (p) => p.route);
  return [...routes].flatMap(([, ofRoute]) => {
    const kms = [...Map.groupBy(ofRoute, (p) => p.km)]
      .filter(([, same]) => same.every((p) => apartM(p, same[0] as Post) <= PAIR_M))
      .sort(([a], [b]) => a - b);
    if (kms.length < 2) return [];
    let before = [0, 0, 0];
    const numbers = kms.flatMap(([km, same]) => {
      const post = [
        km,
        Math.round(mean(same.map((p) => p.lon)) * 1e5),
        Math.round(mean(same.map((p) => p.lat)) * 1e5),
      ];
      const step = post.map((n, i) => n - (before[i] as number));
      before = post;
      return step;
    });
    return numbers.join(" ");
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const posts = process.argv.slice(2).flatMap((file) => postsOf(readFileSync(file, "utf8")));
  console.log("# Kilometre posts: IGR-RT, CC BY 4.0 scne.es, changed (catalonia-posts.ts)");
  console.log(packPosts(posts).join("\n"));
}
