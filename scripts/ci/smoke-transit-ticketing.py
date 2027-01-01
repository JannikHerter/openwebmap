"""Run the daily importer on a private GTFS feed and check ticket links offline.

    MOTIS_IMAGE=localhost/openwebmap-motis:2.11.4-mmap python3 -I scripts/ci/smoke-transit-ticketing.py
"""

import datetime as dt
import json
import os
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

# Use tomorrow so the service is inside the import window even across midnight UTC.
day = (dt.datetime.now(dt.timezone.utc).date() + dt.timedelta(days=1)).strftime("%Y%m%d")
files = {
    "agency.txt": """agency_id,agency_name,agency_url,agency_timezone,ticketing_deep_link_id
TEST,Test provider,https://example.com,Europe/Berlin,buy
""",
    "ticketing_deep_links.txt": """ticketing_deep_link_id,web_url,android_intent_uri,ios_universal_link_url
buy,https://example.com/tickets,,
""",
    "stops.txt": """stop_id,stop_name,stop_lat,stop_lon
S1,One,49.88,8.664
S2,Two,49.878,8.661
S3,Three,49.873,8.656
""",
    "calendar_dates.txt": f"service_id,date,exception_type\nONCE,{day},1\n",
    "routes.txt": """route_id,agency_id,route_short_name,route_long_name,route_type
R1,TEST,10,The test line,3
""",
    "trips.txt": """route_id,service_id,trip_id,ticketing_type
R1,ONCE,OK,0
R1,ONCE,TRIP,1
R1,ONCE,TO,0
R1,ONCE,FROM,0
""",
    "stop_times.txt": """trip_id,arrival_time,departure_time,stop_id,stop_sequence,ticketing_type
OK,08:00:00,08:00:00,S1,1,0
OK,08:10:00,08:10:00,S2,2,0
TRIP,09:00:00,09:00:00,S1,1,0
TRIP,09:10:00,09:10:00,S2,2,0
TO,10:00:00,10:00:00,S1,1,0
TO,10:10:00,10:10:00,S3,2,1
FROM,11:00:00,11:00:00,S3,1,1
FROM,11:10:00,11:10:00,S2,2,0
""",
}

with tempfile.TemporaryDirectory() as work:
    # import-transit.sh resolves data/transit relative to itself. Give it its own root,
    # lock and container, so this never touches a real import or reads a live feed.
    scripts = Path(work, "scripts/data")
    scripts.mkdir(parents=True)
    for name in ("import-transit.sh", "transit-lock.sh", "transit-prepare-feed.py", "transit-feeds.sh",
                 "transit-short-transfers.py", "transit-ended.py",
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

    image = os.environ["MOTIS_IMAGE"]
    subprocess.run([scripts / "import-transit.sh", "build"], check=True, env={
        **os.environ, "TRANSIT_IMPORT_CONTAINER": f"owm-ticketing-{os.getpid()}",
        "TRANSIT_ONLY_FEEDS": "test", "TRANSIT_RT": "0", "TRANSIT_GBFS": "0", "TRANSIT_STREET_GRAPH": "0",
    })

    build = transit / "build"
    # One route with a purchase link. One trip and one stop (S3) exclude ticketing.
    ticketable = {
        f"{day}_08:00_test_OK": True,
        f"{day}_09:00_test_TRIP": False,
        f"{day}_10:00_test_TO": False,
        f"{day}_11:00_test_FROM": False,
    }
    queries = "".join(f"/api/v6/trip?tripId={trip}\n" for trip in ticketable)
    (build / "queries.txt").write_text(queries)
    subprocess.run(["docker", "run", "--rm", "--network=none", "-u", f"{os.getuid()}:{os.getgid()}",
                    "-v", f"{transit}:/transit", "-w", "/transit/build", image, "/motis", "batch"],
                   check=True)
    responses = (build / "responses.txt").read_text().splitlines()
    for trip, line in zip(ticketable, responses, strict=True):
        leg, = json.loads(line)["legs"]
        assert leg["tripId"] == trip and leg["duration"] == 600, leg
        if ticketable[trip]:
            assert leg["ticketUrls"]["web"].startswith("https://example.com/tickets?"), leg
        else:
            assert "ticketUrls" not in leg, leg
    print("All four trips run. Only OK has a ticket link.")
