#!/usr/bin/env python3
"""Writes the JPEG fixtures of apps/places/test/jpeg-crop.test.ts and proves what it expects:
images of 2 × 2 tiles of 32 px as the state WMS send them (4:2:0 with Huffman tables made for
the image, 4:2:2 and 4:4:4 with the standard ones) and the baseline variants around them (grey,
restart markers), cut by jpeg-crop.ts. libjpeg (djpeg, without smoothing the colours) must
decode every tile to exactly the pixels of its part of the image; then the tiles' SHA-256 go
to cut.json, for the test.
`<name>.png` has the pixels libjpeg decodes, for apps/places/test/jpeg-decode.test.ts.
`progressive.jpg` can't be cut. `flat-2x2.jpg` and `flat-2x1.jpg`: tiles of 256 px, each of one
colour; `flat-parts.jpg`: one tile of the same four.

    python3 -I apps/places/scripts/make-jpeg-fixtures.py    (needs Pillow, djpeg and Node)
"""
import base64
import hashlib
import io
import json
import os
import subprocess

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "test", "fixtures", "jpeg")
CUT = """import { readFileSync } from "node:fs";
import { cutJpeg } from "./jpeg-crop.ts";
const tiles = cutJpeg(readFileSync(process.argv[1]), 2, 2, 32);
console.log(JSON.stringify(tiles.map((t) => t.toString("base64"))));"""


def photo(x, y):
    """Smooth colours, some noise and hard edges (large steps from one block to the next)."""
    noise = (x * 7919 + y * 104729 + x * y * 31) % 23
    edge = 90 if (x // 13 + y // 9) % 2 else 0
    return min(255, x * 2 + edge + noise), min(255, y * 2 + edge), min(255, 40 + (x + y) + noise)


def pixels(jpeg):
    # no smoothing of the colours across block borders: a tile has no neighbours to smooth with
    ppm = subprocess.run(["djpeg", "-nosmooth", "-ppm"], input=jpeg, capture_output=True, check=True).stdout
    return Image.open(io.BytesIO(ppm)).convert("RGB")


image = Image.new("RGB", (64, 64))
image.putdata([photo(x, y) for y in range(64) for x in range(64)])
variants = {
    "420-optimized": (image, {"subsampling": "4:2:0", "optimize": True}),
    "422": (image, {"subsampling": "4:2:2"}),
    "444": (image, {"subsampling": "4:4:4"}),
    "grey": (image.convert("L"), {}),
    "restarts": (image, {"subsampling": "4:2:0", "restart_marker_blocks": 3}),
    "progressive": (image, {"progressive": True}),
}
os.makedirs(OUT, exist_ok=True)
expected = {}
for name, (im, options) in variants.items():
    path = os.path.join(OUT, f"{name}.jpg")
    im.save(path, quality=85, **options)
    if name == "progressive":
        continue
    with open(path, "rb") as f:
        whole = pixels(f.read())
    whole.save(os.path.join(OUT, f"{name}.png"), optimize=True)
    cut = subprocess.run(
        ["node", "--input-type=module", "-e", CUT, path],
        cwd=os.path.join(HERE, "..", "src"), capture_output=True, check=True, text=True,
    ).stdout
    tiles = [base64.b64decode(t) for t in json.loads(cut)]
    for i, tile in enumerate(tiles):
        x, y = i % 2 * 32, i // 2 * 32
        assert pixels(tile).tobytes() == whole.crop((x, y, x + 32, y + 32)).tobytes(), (name, i)
    expected[name] = [hashlib.sha256(t).hexdigest() for t in tiles]
with open(os.path.join(OUT, "cut.json"), "w") as f:
    json.dump(expected, f, indent=2)
    f.write("\n")

flat = Image.new("RGB", (512, 512))
for i, colour in enumerate([(200, 30, 30), (30, 200, 30), (30, 30, 200), (200, 200, 30)]):
    flat.paste(colour, (i % 2 * 256, i // 2 * 256, i % 2 * 256 + 256, i // 2 * 256 + 256))
flat.save(os.path.join(OUT, "flat-2x2.jpg"), quality=75, optimize=True)
flat.crop((0, 0, 512, 256)).save(os.path.join(OUT, "flat-2x1.jpg"), quality=75, optimize=True)
flat.resize((256, 256), Image.Resampling.NEAREST).save(os.path.join(OUT, "flat-parts.jpg"), quality=75)

# A WMTS border tile, black on the right where there are no photos.
border = Image.new("RGB", (256, 256))
border.paste((80, 90, 70), (0, 0, 128, 256))
border.save(os.path.join(OUT, "border.jpg"), quality=75, optimize=True)
