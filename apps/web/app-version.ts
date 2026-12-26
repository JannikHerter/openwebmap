/**
 * The commit the web app is built from, on its page (`<html data-version="b87204e31">`): Settings
 * show it, for bug reports. On the page, not in a script: the scripts keep their names from one
 * commit to the next, so browsers keep them.
 */
import { execFileSync } from "node:child_process";
import type { Plugin } from "vite";

/** `OWM_COMMIT` in the gateway's image (infra/gateway/Dockerfile), which is built without .git. */
function commit(): string {
  if (process.env.OWM_COMMIT) return process.env.OWM_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "?"; // a download without git
  }
}

export function appVersion(): Plugin {
  return {
    name: "owm-app-version",
    transformIndexHtml: (html) =>
      html.replace(/(<html [^>]*data-app)(?=>)/, `$1 data-version="${commit().slice(0, 9)}"`),
  };
}
