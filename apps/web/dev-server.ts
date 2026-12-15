/**
 * The web app's dev server: its port and which checkout it serves. Each checkout of the repo
 * gets its own port, so the e2e tests and scripts of one git worktree never talk to another
 * worktree's Vite server:
 *   - the main checkout (`.git` is a folder): 5173
 *   - a linked worktree (`.git` is a file): 15200–15999, from a hash of its path
 *   - OWM_WEB_PORT overrides both
 * `vite preview` likewise: 4173 for the main checkout, a worktree's dev port + 1000
 * (16200–16999); `vite preview --port` overrides it.
 * Two worktrees can still land on the same port: Vite then refuses to start (`strictPort`),
 * and the e2e tests and scripts refuse a server that serves another checkout
 * (`assertOwnDevServer`; a URL given to a script explicitly isn't checked).
 *
 *   node dev-server.ts          prints this checkout's dev server URL
 */
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";

export const MAIN_PORT = 5173;
export const MAIN_PREVIEW_PORT = 4173;
const WORKTREE_PORTS = { first: 15200, count: 800 };
const PREVIEW_OFFSET = 1000;

/** The root of the checkout this file is in. */
export const checkoutRoot = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));

function isLinkedWorktree(root: string): boolean {
  try {
    return statSync(join(root, ".git")).isFile();
  } catch {
    return false;
  }
}

/** A linked worktree's dev server port, from its path; undefined for the main checkout. */
function worktreePort(root: string): number | undefined {
  if (!isLinkedWorktree(root)) return undefined;
  const hash = createHash("sha256").update(root).digest().readUInt32BE(0);
  return WORKTREE_PORTS.first + (hash % WORKTREE_PORTS.count);
}

export function devPortFor(root: string, override: string | undefined): number {
  if (override) {
    const port = Number(override);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error(`OWM_WEB_PORT must be a port number, not "${override}"`);
    return port;
  }
  return worktreePort(root) ?? MAIN_PORT;
}

export function previewPortFor(root: string): number {
  const port = worktreePort(root);
  return port === undefined ? MAIN_PREVIEW_PORT : port + PREVIEW_OFFSET;
}

export const devPort = devPortFor(checkoutRoot, process.env.OWM_WEB_PORT);
export const previewPort = previewPortFor(checkoutRoot);
export const devUrl = `http://localhost:${devPort}/`;

/** Answers with the checkout the dev server serves (`{ root }`), for `assertOwnDevServer`. */
export const CHECKOUT_PATH = "/__owm/checkout";

export function checkoutEndpoint(): Plugin {
  function identify(server: ViteDevServer | PreviewServer, bundle?: string) {
    server.middlewares.use(CHECKOUT_PATH, (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ root: checkoutRoot, bundle }));
    });
  }
  return {
    name: "owm-checkout-endpoint",
    apply: "serve",
    configurePreviewServer(server) {
      if (server.config.mode === "e2e") identify(server, basename(server.config.build.outDir));
    },
    configureServer(server) {
      identify(server);
      // Only a server explicitly started for an agent. A connected HMR client
      // (even a tab with no ongoing HTTP requests) still needs its server.
      const seconds = Number(process.env.OWM_AGENT_IDLE_SECONDS);
      if (!(seconds > 0)) return;
      const timer = setTimeout(() => {
        if (server.ws.clients.size > 0) timer.refresh();
        else void server.close();
      }, seconds * 1000);
      server.httpServer?.once("close", () => clearTimeout(timer));
      server.middlewares.use((_req, _res, next) => {
        timer.refresh();
        next();
      });
    },
  };
}

/** Throws unless the server at `url` is this checkout's dev server. */
export async function assertOwnDevServer(
  url: string,
  expectedBundle?: () => string,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(new URL(CHECKOUT_PATH, url), { signal: AbortSignal.timeout(5000) });
  } catch {
    throw new Error(`Nothing answers at ${url}: start the dev server (pnpm dev:web).`);
  }
  const { root, bundle } =
    res.ok && res.headers.get("content-type")?.startsWith("application/json")
      ? ((await res.json()) as { root?: unknown; bundle?: unknown })
      : {};
  if (root === checkoutRoot) {
    if (bundle !== undefined && bundle !== expectedBundle?.())
      throw new Error(
        `${url} serves a different test bundle. Wait for that run or use another OWM_WEB_PORT.`,
      );
    return;
  }
  throw new Error(
    typeof root === "string"
      ? `${url} is the dev server of ${root}, not of this checkout (${checkoutRoot}). ` +
          "Stop that server, or give this checkout another port with OWM_WEB_PORT."
      : `${url} doesn't say which checkout it serves (no ${CHECKOUT_PATH}): an old dev server ` +
          "or not this app. Stop it, or give this checkout another port with OWM_WEB_PORT.",
  );
}

if (import.meta.main) console.log(devUrl);
