import type { PackFile } from "./host.ts";

/** What `current.json` says (scripts/data/publish-packs.py). */
interface Current {
  format: number;
  /** the release in service, next to this file */
  manifest: string;
  /** Closed roads and speeds of now, for this release. Loaded whole: it says nothing about a trip. */
  live?: string;
}

interface Manifest {
  format: number;
  /** each a stack of packs, the newest first */
  datasets: Record<string, { file: string; len: number; root: number }[]>;
}

const FORMAT = 1;

export async function get(url: URL, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function read<T extends { format: number }>(url: URL, init?: RequestInit): Promise<T> {
  const value = (await (await get(url, init)).json()) as T;
  if (value.format !== FORMAT) throw new Error(`${url}: format ${value.format}`);
  return value;
}

/**
 * The files of the release that is in service. All paths are relative to `current.json`. Rejects when the
 * release lacks one of the datasets: a server may have only some.
 */
export async function readRelease(current: URL, wanted: readonly string[], signal?: AbortSignal) {
  const { manifest, live } = await read<Current>(current, { cache: "no-cache", signal });
  const { datasets } = await read<Manifest>(new URL(manifest, current), { signal });
  return {
    datasets: wanted.map((name): [string, PackFile[]] => {
      const stack = datasets[name];
      if (!stack) throw new Error(`${manifest} has no ${name}`);
      const files = stack.map(({ file, len, root }) => ({
        url: new URL(file, current).href,
        len,
        root,
      }));
      return [name, files];
    }),
    live: live ? new URL(live, current) : undefined,
  };
}
