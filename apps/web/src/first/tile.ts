/** Reads a vector tile (Mapbox Vector Tile 2.1): no more of it than the start map draws. */
import type { Props, Value } from "./expression.ts";

export interface TileFeature {
  type: number;
  props: Props;
  /** Calls these for every ring or line, in the tile's units. */
  draw(path: {
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    closePath(): void;
  }): void;
}
export interface TileLayer {
  extent: number;
  features: TileFeature[];
}

const text = new TextDecoder();

export function readTile(bytes: Uint8Array): Map<string, TileLayer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const b = bytes[at++] as number;
      value += (b & 127) * scale;
      if (b < 128) return value;
    }
  };
  /** Calls `field` for each field up to `end`, then goes on behind what it didn't read. */
  const message = (end: number, field: (id: number, end: number) => void) => {
    while (at < end) {
      const tag = varint();
      const wire = tag & 7;
      if (wire === 0) {
        const start = at;
        field(tag >> 3, 0);
        if (at === start) varint();
        continue;
      }
      const stop = wire === 2 ? varint() + at : at + (wire === 5 ? 4 : 8);
      field(tag >> 3, stop);
      at = stop;
    }
  };
  const string = (end: number) => text.decode(bytes.subarray(at, end));

  const layers = new Map<string, TileLayer>();
  message(bytes.length, (id, layerEnd) => {
    if (id !== 3) return;
    let name = "";
    const keys: string[] = [];
    const values: Value[] = [];
    const layer: TileLayer = { extent: 4096, features: [] };
    const raw: Array<[type: number, tags: number[], from: number, to: number]> = [];
    message(layerEnd, (field, end) => {
      if (field === 1) name = string(end);
      else if (field === 3) keys.push(string(end));
      else if (field === 5) layer.extent = varint();
      else if (field === 4)
        message(end, (kind, stop) => {
          values.push(
            kind === 1
              ? string(stop)
              : kind === 2
                ? view.getFloat32(at, true)
                : kind === 3
                  ? view.getFloat64(at, true)
                  : kind === 7
                    ? varint() > 0
                    : kind === 6
                      ? unzigzag(varint())
                      : varint(),
          );
        });
      else if (field === 2) {
        const feature: (typeof raw)[number] = [0, [], 0, 0];
        message(end, (part, stop) => {
          if (part === 2) while (at < stop) feature[1].push(varint());
          else if (part === 3) feature[0] = varint();
          else if (part === 4) {
            feature[2] = at;
            feature[3] = stop;
          }
        });
        raw.push(feature);
      }
    });
    for (const [type, tags, from, to] of raw) {
      const props: Props = {};
      for (let i = 0; i < tags.length; i += 2)
        props[keys[tags[i] as number] as string] = values[tags[i + 1] as number] as Value;
      layer.features.push({
        type,
        props,
        draw(path) {
          at = from;
          let x = 0;
          let y = 0;
          while (at < to) {
            const command = varint();
            const kind = command & 7;
            if (kind === 7) path.closePath();
            else
              for (let i = command >> 3; i > 0; i--) {
                x += unzigzag(varint());
                y += unzigzag(varint());
                if (kind === 1) path.moveTo(x, y);
                else path.lineTo(x, y);
              }
          }
        },
      });
    }
    layers.set(name, layer);
  });
  return layers;
}

const unzigzag = (n: number) => (n % 2 ? -(n + 1) / 2 : n / 2);
