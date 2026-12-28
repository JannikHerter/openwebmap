"""Synthetic Radar-DPC SRI in the format of 2026-12-19. Run here with numpy and Pillow."""
import gzip
import io
import numpy as np
from PIL import Image, TiffImagePlugin

rates = np.zeros((1400, 1200), dtype=np.float32)
rates[660, :595] = np.arange(595) / 10  # exercises LZW code width changes
rates[660, 595:600] = [-9999, 6, 0, 0.05, 0.125]
tags = {
    269: "/data2/RADAR/TIF/2026/12/19/SRI_adj/SRI_adj_19-12-2026_03-50.tif",
    33550: (1000., 1000., 0.),
    33922: (0., 0., 0., -600000., 650000., 0.),
    34735: (1, 1, 0, 7, 1024, 0, 1, 1, 1025, 0, 1, 1, 2048, 0, 1, 4326, 3075, 0, 1, 1,
            3076, 0, 1, 9001, 3080, 34736, 1, 0, 3081, 34736, 1, 1),
    34736: (12.5, 42.),
}
TiffImagePlugin.STRIP_SIZE = 4800  # one row
out = io.BytesIO()
Image.fromarray(rates).save(out, format="TIFF", compression="tiff_lzw", tiffinfo=tags)
with open("sri.tif.gz", "wb") as f:
    f.write(gzip.compress(out.getvalue(), mtime=0))
