#!/usr/bin/env python3
"""Writes the radar test files, hand-made in the structure of the real ones (2026-12-11):
MeteoSwiss's ODIM HDF5 radar composite (rzc.h5) and GeoSphere's NetCDF nowcast, one step
(nowcast-step.nc: an older run's analysis, as one step comes, its time in days) and the newest
run from its analysis (nowcast-run.nc: two steps, in minutes), each with its leadtime, and a
forecast step where an analysis was asked for (nowcast-lead.nc), an older run over the same
times (nowcast-old.nc), and an answer without steps (nowcast-empty.nc).
Needs h5py and numpy:  python3 make.py  (in this folder)."""
import h5py
import numpy as np

# MeteoSwiss RZC: 640 × 710 cells of 1 km, the first row the northern one (LV95 N 1,480 km)
rate = np.full((640, 710), np.nan)
rate[:, :] = 0.0
rate[280:300, 340:360] = 5.0  # rain around LV95 E 2,600 km, N 1,190 km (Bern)
rate[0, 0] = np.nan  # no measurement
with h5py.File("rzc.h5", "w") as f:
    f.attrs["Conventions"] = np.bytes_(b"ODIM_H5/V2_4")
    d = f.create_dataset("dataset1/data1/data", data=rate, dtype=">f8", compression="gzip")
    d.attrs["CLASS"] = np.bytes_(b"IMAGE")
    w = f["dataset1/data1"].create_group("what")
    w.attrs["gain"] = 1.0
    w.attrs["offset"] = 0.0
    w.attrs["nodata"] = np.nan
    w.attrs["undetect"] = 0.0
    w.attrs["quantity"] = np.bytes_(b"RATE")
    w.attrs["unit"] = np.bytes_(b"mm/h")


def nowcast(path, units, steps, leads):
    """rr: precipitation sum of the 15 minutes before, int16 in 0.01 kg m-2, rows from the south."""
    with h5py.File(path, "w") as f:
        rr = np.zeros((len(steps), 431, 701), dtype=np.int16)
        for s, value in enumerate(steps):
            rr[s, 100:120, 300:320] = value  # Austria Lambert x 320–339 km, y 290–309 km
        rr[:, 0, 0] = -999
        # (the real file's rr has scale_factor 0.01 and missing_value -999, but jsfive shows no
        # attributes of it: parseNowcast assumes them, and so does this file, without any)
        f.create_dataset("rr", data=rr, compression="gzip" if steps else None)
        t = f.create_dataset("time", data=np.array([i * (15 if "minutes" in units else 0) for i in range(len(steps))], dtype=np.int64))
        t.attrs["units"] = np.bytes_(units.encode())
        # hours since the run's start: 0 for its analysis
        lead = f.create_dataset("leadtime", data=np.array(leads, dtype=np.float64))
        lead.attrs["units"] = np.bytes_(b"hours")


nowcast("nowcast-step.nc", "days since 2026-12-11 17:00:00", [50], [0])
nowcast("nowcast-run.nc", "minutes since 2026-12-11 17:15:00", [25, 100], [0, 0.25])
# what an offset one run too far back gives (a run the API skipped): 16:45's forecast for 17:00
nowcast("nowcast-lead.nc", "days since 2026-12-11 17:00:00", [75], [0.25])
# an older run's steps for the same times as nowcast-run.nc's (2 mm/h instead of 1 and 4)
nowcast("nowcast-old.nc", "minutes since 2026-12-11 17:00:00", [50, 50, 50], [0, 0.25, 0.5])
# what a run the API doesn't have yet gives: no steps
nowcast("nowcast-empty.nc", "minutes since 2026-12-11 17:30:00", [], [])
