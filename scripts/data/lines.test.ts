import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { geoJsonSeq, lines } from "./lines.ts";

/** A stream that hands over `text` in pieces of `size` bytes, cutting through characters. */
const stream = (text: string, size = 7) => {
  const bytes = Buffer.from(text);
  const chunks: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
  return Readable.from(chunks);
};
const all = async <T>(items: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
};

// as osmium exports a doctors' practice (2026-12, names changed): U+2028 in a tag value,
// unescaped
const OPERATOR = "Dr. med. A. Muster,\u2028B. Beispiel\u2028und C. Probe";
const RECORD = `\u001e{"type":"Feature","geometry":{"type":"Point","coordinates":[8.6,50.1]},"properties":{"operator":"${OPERATOR}","name":"Praxis\u2029Mitte"}}`;

describe("lines", () => {
  it("ends a line only at \\n, not at U+2028 or U+2029", async () => {
    expect(await all(lines(stream(`a\u2028b\nc\u2029d\n`)))).toEqual(["a\u2028b", "c\u2029d"]);
  });

  it("joins lines and multi-byte characters across chunks", async () => {
    const text = `${"ä€😀".repeat(50)}\n${"x".repeat(1000)}\n`;
    for (const size of [1, 2, 3, 5, 64])
      expect(await all(lines(stream(text, size)))).toEqual(["ä€😀".repeat(50), "x".repeat(1000)]);
  });

  it("drops a \\r before the \\n and keeps a last line without \\n", async () => {
    expect(await all(lines(stream("a\r\n\nb")))).toEqual(["a", "", "b"]);
    expect(await all(lines(stream("")))).toEqual([]);
  });
});

describe("geoJsonSeq", () => {
  it("parses a record with U+2028 in a tag value", async () => {
    const records = await all(
      geoJsonSeq<{ properties: Record<string, string> }>(stream(`${RECORD}\n\n${RECORD}\n`)),
    );
    expect(records).toHaveLength(2);
    expect(records[0]?.properties.operator).toBe(OPERATOR);
    expect(records[1]?.properties.name).toBe("Praxis\u2029Mitte");
  });
});
