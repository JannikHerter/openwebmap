"""Run the daily importer on a private GTFS feed and check the walks between stops offline.

    MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap python3 -I scripts/ci/smoke-transit-walks.py
"""

import datetime as dt
import json
import os
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

day = dt.datetime.now(dt.timezone.utc).date() + dt.timedelta(days=1)
# Line 1 ends at A. Line 2 leaves from B, 300 m on, and then from C, 100 m farther. Line 3
# leaves from D, 330 m from A on the other side, with no way there.
files = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nT,Test,https://example.com,UTC\n",
    "stops.txt": """stop_id,stop_name,stop_lat,stop_lon
X,Start,50.0500,8.0
A,A,50.0000,8.0
B,B,49.9973,8.0
C,C,49.9961,8.0
Y,End,49.9000,8.0
D,D,50.0030,8.0
Z,Other end,50.2000,8.0
""",
    "calendar_dates.txt": f"service_id,date,exception_type\nONCE,{day:%Y%m%d},1\n",
    "routes.txt": "route_id,agency_id,route_short_name,route_type\n1,T,1,3\n2,T,2,3\n3,T,3,3\n",
    "trips.txt": "route_id,service_id,trip_id\n1,ONCE,T1\n2,ONCE,T2\n3,ONCE,T3\n",
    "stop_times.txt": """trip_id,arrival_time,departure_time,stop_id,stop_sequence
T1,08:00:00,08:00:00,X,1
T1,08:10:00,08:10:00,A,2
T2,08:16:00,08:16:00,B,1
T2,08:17:00,08:17:00,C,2
T2,08:30:00,08:30:00,Y,3
T3,08:30:00,08:30:00,D,1
T3,08:40:00,08:40:00,Z,2
""",
}
A, B, C, D = "5000000 800000", "4999730 800000", "4999610 800000", "5000300 800000"

with tempfile.TemporaryDirectory() as work:
    # import-transit.sh resolves data/transit relative to itself: a root, lock and container
    # of its own, so this never touches a real import.
    scripts = Path(work, "scripts/data")
    scripts.mkdir(parents=True)
    for name in ("import-transit.sh", "transit-lock.sh", "transit-prepare-feed.py", "transit-feeds.sh",
                 "transit-short-transfers.py", "transit-exits.py", "transit-ended.py",
                 "transit-feeds.py", "transit-hosts.json", "sharing-feeds.py", "sharing-feeds.jsonl", "regions.sh"):
        shutil.copy(Path(__file__).resolve().parents[1] / "data" / name, scripts)
    # (required: a crash must stop this import, not leave the feed out)
    (scripts / "transit-feeds.jsonl").write_text(
        '{"id": "test", "country": "de", "url": "https://example.com", "required": true}\n')
    transit = Path(work, "data/transit")
    (transit / "feeds").mkdir(parents=True)
    with zipfile.ZipFile(transit / "feeds/test.gtfs.zip", "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
    build = transit / "build"
    build.mkdir()
    (build / "queries.txt").write_text("".join(
        f"/api/v6/plan?fromPlace=test_X&toPlace=test_{to}&time={day}T07:55:00Z&useRoutedTransfers={walks}\n"
        for to, walks in (("Y", "true"), ("Y", "false"), ("Z", "true"), ("Z", "false"))))

    def run():
        """The rides and walks of the plans to Y and to Z, each with walks and without, and the walks MOTIS lacks."""
        subprocess.run([scripts / "import-transit.sh", "build"], check=True, env={
            **os.environ, "TRANSIT_IMPORT_CONTAINER": f"owm-walks-{os.getpid()}",
            "TRANSIT_ONLY_FEEDS": "test", "TRANSIT_RT": "0", "TRANSIT_GBFS": "0", "TRANSIT_STREET_GRAPH": "0",
        })
        log = subprocess.run(["docker", "run", "--rm", "--network=none", "-u", f"{os.getuid()}:{os.getgid()}",
                              "-v", f"{transit}:/transit", "-w", "/transit/build", os.environ["MOTIS_IMAGE"],
                              "/motis", "batch"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        print(log.stdout)
        log.check_returncode()
        # of this import, not left from the one before
        assert "using data/tt_bounds.bin" in log.stdout, "the searches don't use the import's graph for the lower bounds"
        plans = []
        for line in (build / "responses.txt").read_text().splitlines():
            trips = json.loads(line)["itineraries"]
            plans.append([(leg["mode"], leg["from"]["name"], leg["to"]["name"], leg["duration"] // 60)
                          for leg in (trips[0]["legs"] if trips else [])])
        return plans, (build / "walks-wanted.txt").read_text().splitlines()

    plans, wanted = run()
    assert plans == [[], [], [], []], plans
    # not A–C: line 2 is nearer at B
    assert wanted == [f"{B} {A}", f"{A} {D}"], wanted

    # 200 s, and no way to D: the same feed is imported again for them
    (transit / "walks.txt").write_text(f"{B} {A} 200 20000\n{A} {D} 0 20000\n")
    plans, wanted = run()
    assert plans == [
        # 4 minutes and one to spare
        [("BUS", "Start", "A", 10), ("WALK", "A", "B", 5), ("BUS", "B", "End", 14)],
        # (apps/transit compares with the search without them, and wheelchairs get only that)
        [],
        [],
        [],
    ], plans
    assert wanted == [], wanted

    # The feed itself says 20 minutes from A to B: too long for the bus 6 minutes later. (With C the group is one of
    # three stops, where MOTIS drops ways over 15 minutes, and then the known walk of 200 s comes in.)
    with zipfile.ZipFile(transit / "feeds/test.gtfs.zip", "w") as z:
        for name, text in {**files, "transfers.txt": "from_stop_id,to_stop_id,transfer_type,min_transfer_time\nA,B,2,1200\nB,C,2,120\n"}.items():
            z.writestr(name, text)
    plans, _ = run()
    assert plans == [[], [], [], []], plans
    print("The walk between two stops is planned once it is known. None where there is no way, "
          "and none shorter than the time the feed gives.")

    # Line 4 is a metro. Its platform is 50 m from A, but the way down takes 5 minutes: too long for the train 4
    # minutes after line 1, not for the next one.
    metro = dict(files)
    metro["stops.txt"] = "\n".join(
        line + (",location_type,parent_station" if line.startswith("stop_id") else ",,")
        for line in files["stops.txt"].splitlines()) + """
M,Metro,50.0005,8.0,1,
P,Metro,50.0005,8.0,0,M
E,Entrance,50.0003,8.0,2,M
"""
    metro["pathways.txt"] = ("pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,traversal_time\n"
                             "W,E,P,2,0,300\n")
    metro["routes.txt"] += "4,T,4,1\n"
    metro["trips.txt"] += "4,ONCE,M1\n4,ONCE,M2\n"
    metro["stop_times.txt"] += """M1,08:14:00,08:14:00,P,1
M1,08:30:00,08:30:00,Z,2
M2,08:19:00,08:19:00,P,1
M2,08:35:00,08:35:00,Z,2
"""
    with zipfile.ZipFile(transit / "feeds/test.gtfs.zip", "w") as z:
        for name, text in metro.items():
            z.writestr(name, text)
    plans, _ = run()
    # to Z, in both sets of walks
    assert plans[2] == plans[3] == [("BUS", "Start", "A", 10), ("WALK", "A", "Metro", 6), ("SUBWAY", "Metro", "Other end", 16)], plans

    # At A only T1 may catch the bus one minute later. Keep that possibility in
    # MOTIS and the next legal departure for an ordinary arrival from the other side.
    pair = dict(files)
    pair["trips.txt"] += "1,ONCE,Q\n2,ONCE,R\n2,ONCE,S\n"
    pair["stop_times.txt"] += """Q,08:00:00,08:00:00,Z,1
Q,08:10:00,08:10:00,A,2
R,08:11:00,08:11:00,A,1
R,08:20:00,08:20:00,Y,2
S,08:15:00,08:15:00,A,1
S,08:25:00,08:25:00,Y,2
"""
    pair["transfers.txt"] = """from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_trip_id,to_trip_id
A,A,2,300,,
A,A,2,0,T1,R
"""
    with zipfile.ZipFile(transit / "feeds/test.gtfs.zip", "w") as z:
        for name, text in pair.items():
            z.writestr(name, text)
    (build / "queries.txt").write_text("".join(
        f"/api/v6/plan?fromPlace=test_{start}&toPlace=test_Y&time={day}T{time}:00Z&arriveBy={back}&minTransferTime={minutes}\n"
        for time, back in (("07:55", "false"), ("08:30", "true"))
        for start, minutes in (("X", 0), ("Z", 5))))
    run()
    for line, expected in zip((build / "responses.txt").read_text().splitlines(),
                              [("T1", "R"), ("Q", "S")] * 2, strict=True):
        legs = json.loads(line)["itineraries"][0]["legs"]
        assert tuple(l["tripId"].split("_", 3)[-1] for l in legs if "tripId" in l) == expected, legs
