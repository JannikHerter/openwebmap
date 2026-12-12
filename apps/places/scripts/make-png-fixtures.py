#!/usr/bin/env python3
"""Writes the PNG fixtures of apps/places/test/png.test.ts with libpng's rules (through
Pillow): small images whose pixels follow integer formulas, so the test computes the expected
pixels itself (PATTERNS there must match the ones here). They cover what the state WMS send
for transparent tiles (RGBA; palettes with a tRNS chunk) and the PNG variants around them:
RGB, grey, grey + alpha, 16-bit grey, palettes of 1, 2 and 4 bits, a transparent colour key,
and (written by hand, as Pillow picks the filters itself) all five row filters.

    python3 -I apps/places/scripts/make-png-fixtures.py
"""
import os
import struct
import zlib
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "png")
W, H = 37, 13  # odd sizes: rows that end mid-byte at low bit depths


def rgb(x, y):
    return (x * 7) & 255, (y * 19) & 255, (x * y) & 255


def save(name, im, **opts):
    im.save(os.path.join(OUT, f"{name}.png"), **opts)


def image(mode, f):
    im = Image.new(mode, (W, H))
    im.putdata([f(x, y) for y in range(H) for x in range(W)])
    return im


save("rgb", image("RGB", rgb))
save("rgba", image("RGBA", lambda x, y: (*rgb(x, y), (x * 31 + y * 5) & 255)))
save("grey", image("L", lambda x, y: (x * 5 + y * 3) & 255))
save("grey-alpha", image("LA", lambda x, y: ((x * 5 + y * 3) & 255, (y * 20) & 255)))
save("grey16", image("I;16", lambda x, y: x * 1700 + y * 31))
# a colour that is transparent (tRNS of an RGB image)
save("rgb-key", image("RGB", lambda x, y: (10, 20, 30) if (x + y) % 3 == 0 else rgb(x, y)), transparency=(10, 20, 30))
for bits, colours in [(1, 2), (2, 4), (4, 16), (8, 200)]:
    im = image("P", lambda x, y: (x * 3 + y * 7) % colours)
    im.putpalette([v for i in range(colours) for v in (i * 13 % 256, i * 29 % 256, 255 - i)])
    # palette entries' alpha: every third entry transparent, entry 1 half
    alpha = bytes(0 if i % 3 == 0 else 128 if i == 1 else 255 for i in range(colours))
    save(f"palette{bits}", im, bits=bits, transparency=alpha)


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c


# RGBA rows with filter y % 5 (none, sub, up, average, paeth)
rows = [bytes(v for x in range(W) for v in (*rgb(x, y), (x * 31 + y * 5) & 255)) for y in range(H)]
raw = b""
for y, row in enumerate(rows):
    f = y % 5
    out = bytearray([f])
    for i, v in enumerate(row):
        a = row[i - 4] if i >= 4 else 0
        b = rows[y - 1][i] if y > 0 else 0
        c = rows[y - 1][i - 4] if y > 0 and i >= 4 else 0
        out.append((v - [0, a, b, (a + b) // 2, paeth(a, b, c)][f]) & 255)
    raw += bytes(out)
with open(os.path.join(OUT, "filters.png"), "wb") as fh:
    fh.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
