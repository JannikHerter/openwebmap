import type { Rgba } from "../png.ts";

/**
 * Opaque RGBA → at most 256 colours (median cut over a 5-bit-per-channel histogram), for a
 * palette PNG: a map image is a few flat colours and their anti-aliased edges, which a palette
 * keeps at about 40 % of the true-colour file (messengers drop large preview images).
 */
export function quantize(image: Rgba, colors = 256): { palette: Uint8Array; indices: Uint8Array } {
  const { data } = image;
  const pixels = data.length / 4;
  const counts = new Uint32Array(1 << 15);
  const bin = (i: number) =>
    (((data[i] as number) >> 3) << 10) |
    (((data[i + 1] as number) >> 3) << 5) |
    ((data[i + 2] as number) >> 3);
  for (let i = 0; i < data.length; i += 4) {
    const b = bin(i);
    counts[b] = (counts[b] as number) + 1;
  }
  const used: number[] = [];
  for (let b = 0; b < counts.length; b++) if (counts[b]) used.push(b);

  // boxes of bins, split at the median of their widest channel until there are enough
  const channel = (b: number, c: number) => (b >> (10 - 5 * c)) & 31;
  let boxes: number[][] = [used];
  while (boxes.length < colors) {
    let best = -1;
    let bestRange = 0;
    let bestChannel = 0;
    boxes.forEach((box, k) => {
      if (box.length < 2) return;
      // Weigh by the pixels in the box: split where most of the image is.
      let n = 0;
      for (const b of box) n += counts[b] as number;
      const weight = Math.sqrt(n);
      for (let c = 0; c < 3; c++) {
        let lo = 31;
        let hi = 0;
        for (const b of box) {
          const v = channel(b, c);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        const range = (hi - lo) * weight;
        if (range > bestRange) {
          bestRange = range;
          best = k;
          bestChannel = c;
        }
      }
    });
    if (best < 0) break;
    const box = (boxes[best] as number[]).sort(
      (a, b) => channel(a, bestChannel) - channel(b, bestChannel),
    );
    let total = 0;
    for (const b of box) total += counts[b] as number;
    let acc = 0;
    let cut = 1;
    for (; cut < box.length - 1; cut++) {
      acc += counts[box[cut - 1] as number] as number;
      if (acc >= total / 2) break;
    }
    boxes = [...boxes.slice(0, best), box.slice(0, cut), box.slice(cut), ...boxes.slice(best + 1)];
  }

  // each box's colour: the mean of its pixels, in full precision
  const sums = boxes.map(() => [0, 0, 0, 0]);
  const boxOf = new Int16Array(1 << 15).fill(-1);
  boxes.forEach((box, k) => {
    for (const b of box) boxOf[b] = k;
  });
  for (let i = 0; i < data.length; i += 4) {
    const s = sums[boxOf[bin(i)] as number] as number[];
    s[0] = (s[0] as number) + (data[i] as number);
    s[1] = (s[1] as number) + (data[i + 1] as number);
    s[2] = (s[2] as number) + (data[i + 2] as number);
    s[3] = (s[3] as number) + 1;
  }
  const palette = new Uint8Array(boxes.length * 3);
  sums.forEach((s, k) => {
    const n = Math.max(1, s[3] as number);
    palette[k * 3] = Math.round((s[0] as number) / n);
    palette[k * 3 + 1] = Math.round((s[1] as number) / n);
    palette[k * 3 + 2] = Math.round((s[2] as number) / n);
  });
  const indices = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) indices[p] = boxOf[bin(p * 4)] as number;
  return { palette, indices };
}
