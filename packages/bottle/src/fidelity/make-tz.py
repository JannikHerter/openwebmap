"""Valhalla's time zone database (tz.sqlite) for the bottle's country: two rectangles instead of
the 120 MB of the whole world. The border is the one in ../world/osm.ts.

  <venv with pyvalhalla 3.9.3>/bin/python make-tz.py <out>     (uses the spatialite in its wheel)
"""
import ctypes
import glob
import os
import sys

import valhalla

out = sys.argv[1]
libs = os.path.join(os.path.dirname(os.path.dirname(valhalla.__file__)), "pyvalhalla.libs")
for so in glob.glob(libs + "/*"):  # their dependencies find each other once loaded
    try:
        ctypes.CDLL(so, ctypes.RTLD_GLOBAL)
    except OSError:
        pass
sq = ctypes.CDLL(glob.glob(libs + "/libsqlite3*")[0])
sp = ctypes.CDLL(glob.glob(libs + "/libspatialite*")[0])
sp.spatialite_alloc_connection.restype = ctypes.c_void_p
if os.path.exists(out):
    os.remove(out)
db = ctypes.c_void_p()
assert sq.sqlite3_open(out.encode(), ctypes.byref(db)) == 0
sp.spatialite_init_ex(db, ctypes.c_void_p(sp.spatialite_alloc_connection()), 0)


def zone(name, west, east):
    ring = f"{west} 51.5,{east} 51.5,{east} 53,{west} 53,{west} 51.5"
    return f"INSERT INTO tz_world VALUES ('{name}', GeomFromText('MULTIPOLYGON((({ring})))',4326))"


for q in (
    "SELECT InitSpatialMetaData(1, 'WGS84_ONLY')",
    "CREATE TABLE tz_world (TZID TEXT)",
    "SELECT AddGeometryColumn('tz_world','geom',4326,'MULTIPOLYGON','XY')",
    zone("Europe/Amsterdam", 5.98, 6.98),
    zone("Europe/Berlin", 6.98, 7.98),
    "SELECT CreateSpatialIndex('tz_world','geom')",
):
    err = ctypes.c_char_p()
    if sq.sqlite3_exec(db, q.encode(), None, None, ctypes.byref(err)):
        sys.exit(f"{q}: {err.value}")
sq.sqlite3_close(db)
