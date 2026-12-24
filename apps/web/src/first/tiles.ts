/** Downloads the tiles of a view the page doesn't bring with it, the middle of the screen first. */
import { openArchive, type Ranges } from "./archive.ts";
import { type Camera, WORLD } from "./draw.ts";

export function tilesOf(
  ranges: Ranges,
  camera: Camera,
  screen: HTMLElement,
  arrived: (z: number, x: number, y: number, bytes: Uint8Array) => void,
) {
  const archive = openArchive(`${location.origin}/tiles/basemap.pmtiles`, ranges);
  const asked = new Set<string>();
  let stopped = false;
  /** All of one zoom, whatever the fingers do: the app's map brings the others. */
  const level = Math.floor(camera.zoom);

  const load = async () => {
    const z = Math.min(level, await archive.maxzoom);
    const n = 2 ** z;
    const size = WORLD(camera.zoom) / n;
    const [x, y] = [camera.x * n, camera.y * n];
    const [dx, dy] = [screen.clientWidth / 2 / size, screen.clientHeight / 2 / size];
    const wanted: Array<{ i: number; j: number; off: number }> = [];
    for (let i = Math.floor(x - dx); i < x + dx; i++)
      for (let j = Math.max(0, Math.floor(y - dy)); j < Math.min(n, y + dy); j++)
        if (!asked.has(`${i}/${j}`))
          wanted.push({ i, j, off: Math.hypot(i + 0.5 - x, j + 0.5 - y) });
    wanted.sort((a, b) => a.off - b.off);
    for (const { i, j } of wanted) {
      asked.add(`${i}/${j}`);
      const tile = archive.tile(z, i, j).then((bytes) => {
        if (bytes && !stopped) arrived(z, i, j, bytes);
      });
      // the app says what is wrong
      tile.catch(() => {});
      // the middle one comes alone: the others would take most of a slow line from it
      if (wanted.length > 1 && asked.size === 1) await tile.catch(() => {});
    }
  };
  return {
    /** Done when the middle one has arrived or can't, and the others are asked for. */
    load,
    stop() {
      stopped = true;
    },
  };
}
