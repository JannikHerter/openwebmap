import { readdirSync, readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { mergePlaces, toGeoJSON } from "../lib/exchange.ts";
import { toGPX } from "../lib/exportGpx.ts";
import type { SavedPlace } from "../place/saved.ts";
import { readRows } from "./csv.ts";
import { cellCenter, isMapsLink, readLink } from "./google.ts";
import { type ImportItem, osmId, toSaved } from "./item.ts";
import { MAX_FILE_BYTES, MAX_ITEMS, readFiles, readText } from "./readFiles.ts";
import { plainText, readXml } from "./xml.ts";

const FIXTURES = `${import.meta.dirname}/fixtures`;
const fixture = (name: string) => readFileSync(`${FIXTURES}/${name}`);

/** An item as `expected.json` writes it. */
const asExpected = ({ name, lngLat, approximate, extra: { osm, ...extra } }: ImportItem) => ({
  name,
  ...(lngLat ? { at: lngLat.map((d) => Number(d.toFixed(6))) } : {}),
  ...(approximate ? { near: true } : {}),
  more: { ...extra, ...(osm ? { osm: osmId(osm) } : {}) },
});

type Entry = [name: string, content: string | Uint8Array, stored?: boolean];
/** A ZIP with these files. */
function zip(entries: Entry[], sizes?: number): Blob {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content, stored] of entries) {
    const raw = Buffer.from(content);
    const data = stored ? raw : deflateRawSync(raw);
    const path = Buffer.from(name);
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(0x800, 2);
    about.writeUInt16LE(stored ? 0 : 8, 4);
    about.writeUInt32LE(crc32(raw), 10);
    about.writeUInt32LE(data.length, 14);
    about.writeUInt32LE(sizes ?? raw.length, 18);
    about.writeUInt16LE(path.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    parts.push(Buffer.from("PK\x03\x04"), about, path, data);
    directory.push(Buffer.from("PK\x01\x02\x14\0"), about, place, path);
    offset += 30 + path.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...parts, list, end])]);
}
const read = (name: string, blob: Blob, limits?: { file: number; total: number }) =>
  readFiles([{ name, blob }], limits);

/** A Takeout ZIP with a video of just under 4 GiB before the list. Only its headers take space. */
async function largeTakeout(withSizes: boolean) {
  const video = "Takeout/Google Photos/Video.mp4";
  const list = "Takeout/Saved/Lisbon trip.csv";
  const bytes = Buffer.from(
    await zip([
      [video, "", true],
      [list, fixture("Lisbon trip.csv")],
    ]).arrayBuffer(),
  );
  const end = bytes.subarray(-22);
  const files = bytes.subarray(0, end.readUInt32LE(16));
  const directory = bytes.subarray(files.length, -22);
  const gap = 0xfffffffe;
  for (const header of [files.subarray(14), directory.subarray(16)]) {
    header.writeUInt32LE(0x0f6a7026, 0); // CRC-32 of that many zero bytes
    header.writeUInt32LE(gap, 4);
    header.writeUInt32LE(gap, 8);
  }

  // Only the list's offset needs 64 bits, but writers can put the two sizes there too.
  const second = directory.subarray(46 + video.length);
  const fields = withSizes ? [24, 20, 42] : [42];
  const extra = Buffer.alloc(4 + 8 * fields.length);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(extra.length - 4, 2);
  for (const [i, field] of fields.entries()) {
    const value = second.readUInt32LE(field) + (field === 42 ? gap : 0);
    extra.writeBigUInt64LE(BigInt(value), 4 + 8 * i);
    second.writeUInt32LE(0xffffffff, field);
  }
  second.writeUInt16LE(45, 6);
  second.writeUInt16LE(extra.length, 30);

  const directoryAt = gap + files.length;
  const directorySize = directory.length + extra.length;
  const record = Buffer.alloc(56);
  record.write("PK\x06\x06");
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(2n, 24);
  record.writeBigUInt64LE(2n, 32);
  record.writeBigUInt64LE(BigInt(directorySize), 40);
  record.writeBigUInt64LE(BigInt(directoryAt), 48);
  const locator = Buffer.alloc(20);
  locator.write("PK\x06\x07");
  locator.writeBigUInt64LE(BigInt(directoryAt + directorySize), 8);
  locator.writeUInt32LE(1, 16);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(0xffffffff, 16);

  // Even with the longest comment the reader can find the locator without touching the video.
  const comment = Buffer.alloc(65_535);
  end.writeUInt16LE(comment.length, 20);
  const first = 30 + video.length;
  const tail = new Blob([files.subarray(first), directory, extra, record, locator, end, comment]);
  const start = first + gap;
  class WithVideo extends Blob {
    override get size() {
      return start + tail.size;
    }
    override slice(from = 0, to = this.size) {
      if (to <= first) return super.slice(from, to);
      if (from < start) throw new Error("read the video");
      return tail.slice(from - start, to - start);
    }
  }
  return new WithVideo([files.subarray(0, first)]);
}

describe("files of other apps", () => {
  const expected = JSON.parse(fixture("expected.json").toString()) as Record<string, unknown>;
  it.each(Object.entries(expected))("reads %s", async (name, items) => {
    const result = await read(name, new Blob([fixture(name)]));
    expect(result.items.map(asExpected)).toEqual(items);
    expect(result.shapes ?? false).toBe(
      ["my-maps.kml", "my-maps.csv", "organic-maps.gpx"].includes(name),
    );
  });

  it("has an expectation for every file", () => {
    const files = readdirSync(FIXTURES).filter((f) => !/^(README\.md|expected\.json)$/.test(f));
    expect(files.toSorted()).toEqual(Object.keys(expected).toSorted());
  });

  it("reads them in Safari too, whose streams can't be iterated", async () => {
    const stream = ReadableStream.prototype as { [Symbol.asyncIterator]?: unknown };
    const iterator = stream[Symbol.asyncIterator];
    delete stream[Symbol.asyncIterator];
    try {
      const { items } = await read("table.csv", new Blob([fixture("table.csv")]));
      expect(items).toHaveLength(3);
    } finally {
      stream[Symbol.asyncIterator] = iterator;
    }
  });

  it("reads no more places than could be meant, and says so", async () => {
    const rows = "A,50,6\n".repeat(MAX_ITEMS + 1);
    const { items, tooBig } = await read("x.csv", new Blob([`name,lat,lon\n${rows}`]));
    expect(items).toHaveLength(MAX_ITEMS);
    expect(tooBig).toBe(true);
  });

  it("knows a file by its content, not by its name", () => {
    expect(readText(fixture("osmand.gpx").toString(), "download").items).toHaveLength(2);
    expect(readText(fixture("my-maps.kml").toString(), "x.gpx").items).toHaveLength(3);
  });

  it("finds nothing in what is no file of places, or broken", () => {
    for (const text of ["", "not a file", "{broken", '{"type":"FeatureCollection"', "[]", "null"])
      expect(readText(text, "x.json").items).toEqual([]);
    for (const text of ["<html><body>x</body></html>", "<gpx", "<gpx><wpt lat='1' lon='2'>"])
      expect(readText(text, "x.gpx").items).toEqual([]);
    expect(readText(`<kml>${"<a>".repeat(5000)}`, "x.kml").items).toEqual([]);
    expect(readText("Late lunch, long walk, notes\nwith us, on Sunday,", "x.csv").items).toEqual(
      [],
    );
  });
});

describe("our own export", () => {
  const places: SavedPlace[] = [
    {
      id: "n123",
      name: 'Bar "<Muster & Co>"',
      lngLat: [6.5, 50.5],
      address: "Musterstr. 1",
      category: "amenity=bar",
      osm: { type: "node", id: 123 },
      note: "first line\n<b>second</b>",
      list: "🏖️ Holiday",
      moreLists: ["Food", "user"],
      label: "work",
    },
    {
      id: "pin:6.750000,50.250000",
      name: "Garden",
      lngLat: [6.75, 50.25],
      approximate: true,
      ownLabel: "👵 Granny",
    },
    {
      id: "overture:a1",
      name: "Zahnarzt",
      lngLat: [7.0612, 50.8853],
      tags: { "overture:source": "Foursquare", "overture:id": "a1" },
      list: "user",
    },
  ];
  it.each([
    ["GPX", toGPX],
    ["GeoJSON", toGeoJSON],
  ])("keeps lists, home, work, labels and notes as %s", (_, write) => {
    expect(toSaved(readText(write(places), "backup").items)).toEqual(places);
  });
});

describe("ZIP files", () => {
  it("reads a Takeout list past the 4 GiB mark just as it does on its own", async () => {
    const name = "Lisbon trip.csv";
    const direct = await read(name, new Blob([fixture(name)]));
    expect(direct.items).toHaveLength(4);
    for (const withSizes of [false, true])
      expect(await read("takeout.zip", await largeTakeout(withSizes))).toEqual(direct);
  });

  const takeout: Entry[] = [
    ["Takeout/Photos/IMG_1.jpg", "not looked at"],
    ["Takeout/Saved/Lisbon trip.csv", fixture("Lisbon trip.csv")],
    [
      "Takeout/Saved/Films.csv",
      "Title,Note,URL,Tags,Comment\nA film,,https://www.google.com/search?q=x,,",
    ],
    ["Takeout/Maps (your places)/Saved Places.json", fixture("Saved Places.json"), true],
    ["Takeout/Maps/Meine Orte/Benannte Orte.json", fixture("Labelled places.json")],
    ["Takeout/Timeline/Records.json", '{"locations":[]}'],
    ["Takeout/Broken.kml", "<kml"],
    ["Takeout/My Maps/Road trip.kmz", new Uint8Array()],
  ];
  it("finds the places among everything else in Google Takeout", async () => {
    const kmz = await zip([["doc.kml", fixture("my-maps.kml")]]).arrayBuffer();
    const { items, shapes } = await read(
      "takeout.zip",
      zip(takeout.map(([n, c, s]) => [n, n.endsWith(".kmz") ? new Uint8Array(kmz) : c, s])),
    );
    expect(items.map((i) => i.name)).toEqual([
      "Café Beispiel, West",
      "Dropped pin",
      "Miradouro Inventado",
      "Short link",
      "Café Beispiel",
      "Musterweg 2, 50001 Beispielstadt",
      "Musterstr. 7",
      "Büroallee 8",
      "Gartenweg 9",
      "Bistro Muster",
      "Weinstube &big; Beispiel",
      "In a nameless folder",
    ]);
    expect(shapes).toBe(true);
    // the list's café is a starred place too (255 is 0xff), which has the exact coordinates
    expect(items[0]).toMatchObject({ lngLat: [6.5, 50.5], extra: { list: "Lisbon trip" } });
    expect(items[0]?.approximate).toBeUndefined();
    expect(items[6]?.extra.label).toBe("home");
  });

  it("reads a KMZ, and nothing from a damaged ZIP", async () => {
    const kmz = zip([["doc.kml", fixture("organic-maps.kml")]]);
    expect((await read("list.kmz", kmz)).items.map((i) => i.name)).toEqual(["Mustersee"]);
    const bytes = new Uint8Array(await kmz.arrayBuffer());
    expect((await read("cut.kmz", new Blob([bytes.slice(0, -30)]))).items).toEqual([]);
    expect(
      (await read("cut.kmz", new Blob([bytes.slice(0, 300), bytes.slice(400)]))).items,
    ).toEqual([]);
  });

  it("says when a file in a ZIP can't be read, and reads the others", async () => {
    const files = zip([
      ["Bad.csv", "name,lat,lon\nB,50,6"],
      ["Good.csv", "name,lat,lon\nA,50,6"],
    ]);
    const bytes = new Uint8Array(await files.arrayBuffer());
    expect((await read("good.zip", files)).damaged).toBe(false);
    const broken = bytes.slice().fill(0xff, 37, 45);
    const encrypted = bytes.slice();
    const directory = Buffer.from(bytes).indexOf("PK\x01\x02");
    encrypted[directory + 8] = 1;
    for (const changed of [broken, encrypted]) {
      const { items, damaged } = await read("x.zip", new Blob([changed]));
      expect([items.map((i) => i.name), damaged]).toEqual([["A"], true]);
    }
    expect((await read("cut.zip", new Blob([bytes.slice(0, -30)]))).damaged).toBe(true);
    // a file that ends in the middle
    const cut = zip([
      ["cut.json", '{"type":"FeatureCollection","features":['],
      ["Good.csv", "name,lat,lon\nA,50,6"],
    ]);
    const { items, damaged } = await read("x.zip", cut);
    expect([items.map((i) => i.name), damaged]).toEqual([["A"], true]);
  });

  it("isn't confused by a table that begins like a ZIP, numbers of lists, or an open comment", async () => {
    const csv = "PK,Name,Lat,Lon,Listing ID,Group_ID,ListId\n1,A,50,6,77,8,9";
    const { items } = await read("Trip.csv", new Blob([csv]));
    expect(items.map((i) => [i.name, i.extra.list])).toEqual([["A", "Trip"]]);
    expect((await read("x.kml", new Blob([" <!-- <kml>"]))).items).toEqual([]);
  });

  it("stops unpacking what is too big, whatever size the ZIP claims", async () => {
    const bomb = `Title,Note,URL\n${"x".repeat(MAX_FILE_BYTES)}`;
    const good: Entry = ["Good.csv", "name,lat,lon\nA,50,6"];
    const { items, tooBig } = await read("bomb.zip", zip([["Bomb.csv", bomb], good], 10));
    expect(tooBig).toBe(true);
    expect(items.map((i) => i.name)).toEqual(["A"]);
    // all files together have a limit too
    const many = zip(Array.from({ length: 5 }, (_, i) => [`${i}.csv`, "name,lat,lon\nA,50,6"]));
    const limited = await read("many.zip", many, { file: 1000, total: 60 });
    expect(limited.items).toHaveLength(3);
    expect(limited.tooBig).toBe(true);
    // also of what was not taken: a ZIP can list one huge file thousands of times
    const big = `name,lat,lon\n${"A,50,6\n".repeat(50)}`;
    const after = (ending: string) => zip([[`1.${ending}`, big], [`2.${ending}`, big], good]);
    const limits = { file: 100, total: 200 };
    expect((await read("again.zip", after("csv"), limits)).items).toEqual([]);
    // but not of the user's own ZIPs and photos in an export: nothing is read of those
    expect((await read("drive.zip", after("zip"), limits)).items).toHaveLength(1);
  }, 60_000);
});

describe("Google's links", () => {
  it("tells links to places from what else is saved on a list", () => {
    for (const link of [
      "https://www.google.com/maps/place/X/data=!4m2!3m1!1s0x1:0x2",
      "https://www.google.co.uk/maps/search/50.1,6.2",
      "http://maps.google.com/?cid=123",
      "https://maps.app.goo.gl/abc",
      "https://goo.gl/maps/abc",
    ])
      expect(isMapsLink(link), link).toBe(true);
    for (const link of [
      "https://www.google.com/search?q=maps",
      "https://www.google.com/shopping/product/1",
      "https://example.com/maps/place/X",
      "https://google.com.example.com/maps/place/X",
      "",
    ])
      expect(isMapsLink(link), link).toBe(false);
  });

  it("takes exact coordinates, never the middle of the map", () => {
    expect(readLink("https://www.google.com/maps/search/50.5%2C+-6.25")).toEqual({
      lngLat: [-6.25, 50.5],
    });
    expect(readLink("https://maps.google.com/?q=50.5,6.25")).toEqual({ lngLat: [6.25, 50.5] });
    expect(readLink("https://www.google.com/maps/place/Muster/@50.1,6.2,17z")).toEqual({
      name: "Muster",
    });
    expect(readLink("https://maps.google.com/?q=0,0")).toEqual({});
    expect(readLink("https://www.google.com/maps/place/100%/")).toEqual({ name: "100%" });
  });

  it("reads the cell in a feature id: near the place, not at it", () => {
    // the ids of famous sights, and where they are
    const at = (hex: string) => cellCenter(hex)?.map((d) => Number(d.toFixed(3)));
    expect(at("47a851c655f20989")).toEqual([13.378, 52.516]); // Brandenburg Gate
    expect(at("89c259a9b3117469")).toEqual([-73.985, 40.748]); // Empire State Building
    expect(at("6b12ae665e892fdd")).toEqual([151.214, -33.858]); // Sydney Opera House
    expect(cellCenter("0")).toBeUndefined();
    expect(cellCenter("ffffffffffffffff")).toBeUndefined();
  });
});

describe("text", () => {
  it("reads CSV with quotes, line breaks and empty cells", () => {
    expect(readRows('a,"b ""c"", d\ne",\r\n,x\n"open', ",")).toEqual([
      ["a", 'b "c", d\ne', ""],
      ["", "x"],
      ["open"],
    ]);
  });

  it("reads XML that is almost right", () => {
    const seen: string[] = [];
    readXml(`<a x='1>2' y="&#99999999;"><b>1 & 2 &lt;<c></b><d/>&#x41;<![CDATA[<e>]]></a>`, {
      open: (name, attr) => seen.push(`${name}${name === "a" ? attr("x") : ""}`),
      close: (name, text) => seen.push(`/${name}:${text}`),
    });
    expect(seen).toEqual(["a1>2", "b", "c", "/c:", "/b:1 & 2 <", "d", "/d:", "/a:A<e>"]);
  });

  it("makes text of HTML", () => {
    expect(plainText("a < b")).toBe("a < b");
    expect(plainText("<p>One&nbsp;<b>two</b></p><p>three<style>p{}</style></p>")).toBe(
      "One two\nthree",
    );
    expect(plainText("<script>alert(1)")).toBe("");
  });
});

describe("what is saved", () => {
  const item = (name: string, more: Partial<ImportItem> = {}): ImportItem => ({
    name,
    lngLat: [6.5, 50.5],
    extra: {},
    ...more,
  });
  it("is the place the search found, with the user's list and note", () => {
    const found = { id: "N1", name: "Café Beispiel", lngLat: [6.6, 50.6] as [number, number] };
    const extra = { list: "Food", note: "n", address: "from the file" };
    expect(toSaved([item("Beispiel", { found, extra }), { name: "Nowhere", extra: {} }])).toEqual([
      { ...found, list: "Food", note: "n" },
    ]);
  });

  it("is the place already saved there under that name, and puts it on the list", () => {
    const saved: SavedPlace[] = [
      { id: "N1", osm: { type: "node", id: 1 }, name: "Café Beispiel", lngLat: [6.5001, 50.5] },
    ];
    const imported = toSaved([item("Café Beispiel", { extra: { list: "Food" } })], saved);
    expect(mergePlaces(saved, imported).saved).toEqual([{ ...saved[0], list: "Food" }]);
  });

  it("uses the first saved match within 30 m, even across a latitude boundary", () => {
    const name = "Café West";
    const osm = { type: "node", id: 7 } as const;
    const saved: SavedPlace[] = [
      { id: "far", name, lngLat: [6.5, 50.50027] }, // just over 30 m
      { id: "other", name: "Café East", lngLat: [6.5, 50.5] },
      { id: "N7", name: "CAFÉ-WEST", lngLat: [6.5, 50.500269], osm },
      { id: "tie", name, lngLat: [6.5, 50.499731] },
      { id: "closer", name, lngLat: [6.5, 50.5] },
    ];
    const imported = toSaved(
      [
        item(name),
        item(name, { approximate: true }),
        item(name, { extra: { osm: { type: "way", id: 8 } } }),
        item(name, { extra: { tags: { "overture:id": "a1" } } }),
      ],
      saved,
    );
    expect(imported[0]).toEqual({ id: "N7", name, lngLat: [6.5, 50.5], osm });
    expect(imported.map((p) => p.id)).toEqual([
      "N7",
      "pin:6.500000,50.500000",
      "w8",
      "overture:a1",
    ]);
  });

  it("does not scan every saved place for every pin in a second export", () => {
    let reads = 0;
    const at = (i: number): [number, number] => [
      6 + Math.floor(i / 100) / 100,
      50 + (i % 100) / 1000,
    ];
    const saved = Array.from({ length: 1500 }, (_, i) => ({
      id: `N${i}`,
      name: "Water",
      get lngLat() {
        reads++;
        return at(i);
      },
    }));
    toSaved([item("Water", { approximate: true })], saved);
    expect(reads).toBe(0);
    const pins = Array.from({ length: 1000 }, (_, i) => item("Water", { lngLat: at(1000 + i) }));
    const imported = toSaved(pins, saved);
    expect(imported[0]?.id).toBe("N1000");
    expect(imported[999]?.id).toBe("pin:6.190000,50.099000");
    // At most 15 water points per latitude, read once for indexing and twice per candidate.
    expect(reads).toBeLessThanOrEqual(saved.length + 2 * 15 * pins.length);
  });

  it("is a place of its own next to one of another name that is saved at the same spot", () => {
    const saved: SavedPlace[] = [
      { id: "pin:6.500000,50.500000", name: "Muster GmbH", lngLat: [6.5, 50.5] },
    ];
    const work = item("Musterstr. 7", { extra: { list: "L", label: "work" } });
    const merged = mergePlaces(saved, toSaved([work], saved)).saved;
    expect(merged).toMatchObject([saved[0], { name: "Musterstr. 7", list: "L", label: "work" }]);
    expect(merged[0]?.list).toBeUndefined();
  });

  it("keeps two places at one spot apart, the same way each time", () => {
    const twice = toSaved([item("Dentist"), item("Kiosk"), item("Dentist")]);
    const merged = mergePlaces([], twice);
    expect(merged.saved.map((p) => p.name)).toEqual(["Dentist", "Kiosk"]);
    expect(mergePlaces(merged.saved, twice).saved).toBe(merged.saved);
  });
});
