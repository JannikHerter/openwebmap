"""Rows MOTIS doesn't read, because they come after an empty line (a lone \\r counts as empty: utl's get_line strips it).
lostrows.py <zip or unpacked folder> …  → feed, file, line of the first empty one, rows after it, a few of them"""
import os, sys, zipfile
class F:
    def __init__(s, p): s.p = p
    def namelist(s): return os.listdir(s.p)
    def open(s, n): return open(os.path.join(s.p, n), "rb")
READ = {"agency", "stops", "routes", "trips", "stop_times", "calendar", "calendar_dates", "transfers", "frequencies", "shapes", "feed_info", "translations", "attributions",
        "areas", "stop_areas", "location_groups", "location_group_stops", "booking_rules", "levels", "pathways", "fare_attributes", "fare_rules", "fare_media", "fare_products",
        "fare_leg_rules", "fare_transfer_rules", "networks", "route_networks", "timeframes", "rider_categories"}
for p in sys.argv[1:]:
    i = os.path.basename(p).replace(".gtfs.zip", "")
    try: z = F(p) if os.path.isdir(p) else zipfile.ZipFile(p)
    except Exception as e: print(i, "unreadable", type(e).__name__); continue
    for n in sorted(z.namelist()):
        if not n.endswith(".txt") or n[:-4] not in READ: continue
        at = lost = 0; some = []
        with z.open(n) as f:
            for k, line in enumerate(f, 1):
                if at:
                    if line.strip(): lost += 1; some += [line.decode("utf-8", "replace").strip()[:90]] if lost < 4 else []
                elif line in (b"\n", b"\r\n", b"\r"): at = k
        if at: print(i, n, f"empty line {at} of {k}, rows lost: {lost}", *some, sep=" | ")
