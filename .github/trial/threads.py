"""Requests with many car routes that start #997's second thread. threads.py <mix.json> <out folder>

That thread runs for a car route with alternatives that is searched from both ends and shorter than 1,000 km as
the crow flies. With a departure time ("now", as the apps ask) that is from 500 km on, without one always. So:
  threads.json   the mix, every second car route under 500 km without its departure time, and 300 more long routes
  usual.json     the mix as it is: about 4 in 100 route requests are for such long routes
  always.json    200 routes of 500 to 1,000 km, for those that run at all times
"""
import json, math, random, sys


def km(a, b):
    p, q = math.radians(a["lat"]), math.radians(b["lat"])
    h = math.sin((q - p) / 2) ** 2 + math.cos(p) * math.cos(q) * math.sin(math.radians(b["lon"] - a["lon"]) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


mix, out, rand = json.load(open(sys.argv[1])), sys.argv[2], random.Random(997)
cars = [a for a in mix["route"] if a["kind"].startswith("car")]
model = next(a for a in cars if a["kind"].startswith("car 600") and "exclude_locations" not in a["calls"][0]["body"])
ends = [p for a in cars if a["kind"] in ("car 150-600 km", "car 600-1400 km") for p in a["calls"][0]["body"]["locations"]]


def length(a):
    p = a["calls"][0]["body"]["locations"]
    return km(p[0], p[-1])


def far(low, high):
    while True:
        a, b = rand.sample(ends, 2)
        if low <= km(a, b) < high:
            new = json.loads(json.dumps(model))
            new["calls"][0]["body"]["locations"] = [dict(a), dict(b)]
            return new


usual = json.loads(json.dumps(mix))
for stream in usual:
    for i, a in enumerate(usual[stream]):
        a["name"] = f"{stream} {i}"
        if a["kind"].startswith("car"):
            d = length(a)
            a["kind"] = "car over 1000 km" if d >= 1000 else "car 500-1000 km" if d >= 500 else a["kind"].replace("150-600", "150-500")
json.dump(usual, open(f"{out}/usual.json", "w"))
print(f"usual: {len(usual['route'])} route requests, {sum(a['kind'] == 'car 500-1000 km' for a in usual['route'])} start the second thread")
n = 0
for a in cars:
    if length(a) < 500:
        n += 1
        if n % 2:
            del a["calls"][0]["body"]["date_time"]
extra = [far(500, 1000) for _ in range(240)] + [far(1000, 1400) for _ in range(60)]
mix["route"] += extra
rand.shuffle(mix["route"])
count = {}
for i, a in enumerate(mix["route"]):
    a["name"] = f"route {i}"
    if a["kind"].startswith("car"):
        d, thread = length(a), "date_time" not in a["calls"][0]["body"]
        a["kind"] = f"car over 1000 km" if d >= 1000 else "car 500-1000 km" if d >= 500 else a["kind"].replace("150-600", "150-500") + (", no time" if thread else "")
        a["calls"][0]["kind"] = a["kind"]
    count[a["kind"]] = count.get(a["kind"], 0) + 1
for stream in mix:
    for i, a in enumerate(mix[stream]):
        a.setdefault("name", f"{stream} {i}")
always = [{**far(500, 1000), "name": f"always {i}"} for i in range(200)]
json.dump(mix, open(f"{out}/threads.json", "w"))
json.dump(always, open(f"{out}/always.json", "w"))
starts = sum(v for k, v in count.items() if "no time" in k or "500-1000" in k)
print(f"{len(mix['route'])} route requests, {starts} start the second thread: {dict(sorted(count.items()))}")
