/** Only the trace used by routeDetails.ts and Router.lanes, including the web app's retry. */
export function laneRequest(body: unknown) {
  if (!body || typeof body !== "object" || Object.keys(body).length !== 5) return;
  const { encoded_polyline, shape_match, costing, format, directions_options } = body as Record<
    string,
    unknown
  >;
  if (
    typeof encoded_polyline !== "string" ||
    !/^[?-~]+$/.test(encoded_polyline) ||
    (shape_match !== "walk_or_snap" && shape_match !== "map_snap") ||
    typeof costing !== "string" ||
    !["auto", "motorcycle", "motor_scooter", "truck"].includes(costing) ||
    format !== "osrm" ||
    !directions_options ||
    typeof directions_options !== "object" ||
    Object.keys(directions_options).length !== 1 ||
    !("language" in directions_options)
  )
    return;
  const { language } = directions_options;
  if (typeof language !== "string" || !/^[a-zA-Z0-9-]{1,35}$/.test(language)) return;
  return { encoded_polyline, shape_match, costing, format, directions_options: { language } };
}

export type LaneRequest = NonNullable<ReturnType<typeof laneRequest>>;

interface Intersection {
  location: [number, number];
  lanes?: Array<{ indications: string[]; valid: boolean; valid_indication?: string }>;
}

interface Trace {
  code: string;
  matchings: Array<{ legs: Array<{ steps: Array<{ intersections: Intersection[] }> }> }>;
}

// Both clients decide what a malformed step costs: its own lanes, or on Android with a
// downloaded region perhaps the phone's router. Leave them the whole answer to judge.
function validIntersection({ location, lanes }: Intersection): boolean {
  return (
    Array.isArray(location) &&
    location.length === 2 &&
    location.every(Number.isFinite) &&
    Math.abs(location[0]) <= 180 &&
    Math.abs(location[1]) <= 90 &&
    (lanes == null ||
      (Array.isArray(lanes) &&
        lanes.every(
          (lane) =>
            Array.isArray(lane.indications) &&
            lane.indications.every((v) => typeof v === "string") &&
            typeof lane.valid === "boolean" &&
            (lane.valid_indication == null || typeof lane.valid_indication === "string"),
        )))
  );
}

/**
 * Both clients use only the first intersection of each step. Keep even steps without
 * lanes: a successful match on a road with no markings is still a match. Keep the
 * order (including duplicate locations) and every field of each lane as Valhalla sent it.
 * If the router didn't send the expected answer, leave it to the clients as before.
 */
export function laneResponse(bytes: Uint8Array): Uint8Array | string {
  try {
    const { code, matchings } = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as Trace;
    if (code !== "Ok") return bytes;
    return JSON.stringify({
      code,
      matchings: matchings.map(({ legs }) => ({
        legs: legs.map(({ steps }) => ({
          steps: steps.map(({ intersections }) => {
            if (!intersections[0] || !intersections.every(validIntersection))
              throw new Error("unexpected OSRM intersections");
            const { location, lanes } = intersections[0];
            return { intersections: [{ location, lanes }] };
          }),
        })),
      })),
    });
  } catch {
    return bytes;
  }
}
