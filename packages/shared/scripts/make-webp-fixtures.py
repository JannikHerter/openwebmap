#!/usr/bin/env python3
"""Writes the lossless WebP fixtures of packages/shared/src/terrain/webp-lossless.test.ts with libwebp
(through Pillow): small images whose pixels follow integer formulas, so the test computes the
expected pixels itself (PATTERNS there must match the ones here). Each pattern is written
with several encoder settings, to cover the format's parts: palettes with 1, 2, 4 and 8
pixels per byte, the predictor, cross-color and subtract-green transforms, the color cache,
meta prefix codes, backward references, alpha.

    python3 -I packages/shared/scripts/make-webp-fixtures.py
"""
import os
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "src", "terrain", "fixtures", "webp")


def terrarium(h4):  # a height in quarter metres → Terrarium RGB
    v = (h4 + 32768 * 4) * 64  # (h + 32768) * 256
    return 255, (v >> 16) & 255, (v >> 8) & 255, v & 255


PATTERNS = {
    # name: (width, height, (x, y) → (a, r, g, b))
    "one": (1, 1, lambda x, y: (255, 12, 34, 56)),
    "palette2": (37, 13, lambda x, y: (255, 16, 32, 48) if (x * 7 + y * 3) % 5 < 2 else (255, 160, 176, 192)),
    "palette4": (23, 9, lambda x, y: (255, 40 * ((x + 2 * y) % 4), 255 - 30 * ((x + 2 * y) % 4), 7)),
    "palette11": (31, 17, lambda x, y: (255, ((x * x + y) % 11) * 23, 100, ((x * x + y) % 11) * 5)),
    "palette200": (40, 30, lambda x, y: (255, ((x * 13 + y * 7) % 200), ((x * 13 + y * 7) % 200) // 2, 255 - ((x * 13 + y * 7) % 200))),
    "gradient": (64, 48, lambda x, y: (255, (x * 4) & 255, (y * 5 + x) & 255, (x * y) & 255)),
    "alpha": (33, 21, lambda x, y: ((x * 37 + y * 91) & 255, (x * 11) & 255, (y * 17) & 255, (x * y * 3) & 255)),
    "terrain": (96, 80, lambda x, y: terrarium(2000 + (x * x * 3 + y * y * 5 + x * y) % 997)),
}

SETTINGS = {"m0": dict(method=0, quality=0), "m4": dict(method=4, quality=75), "m6": dict(method=6, quality=100)}

for name, (w, h, f) in PATTERNS.items():
    im = Image.new("RGBA", (w, h))
    im.putdata([(r, g, b, a) for y in range(h) for x in range(w) for a, r, g, b in [f(x, y)]])
    for sname, opts in SETTINGS.items():
        im.save(os.path.join(OUT, f"{name}-{sname}.webp"), lossless=True, exact=True, **opts)
