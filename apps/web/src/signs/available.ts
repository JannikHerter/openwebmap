import { withTimeout } from "../lib/http.ts";

/** Roads whose limit on the map differs from the sign beside them (docs/data-sources/street-signs.md). */
export const SIGNS_URL = "/tiles/speed-signs.json";

let answer: Promise<boolean> | undefined;

/** Whether this server has the list; not every one does (204). Asked once per visit. */
export function hasSignChecks(): Promise<boolean> {
  answer ??= fetch(SIGNS_URL, { method: "HEAD", signal: withTimeout() }).then(
    (res) => res.status === 200,
    () => {
      answer = undefined;
      return false;
    },
  );
  return answer;
}
