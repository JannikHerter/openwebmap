# Trial: every fifth route of a mix is one in Türkiye or across its border. tr.py <mix> <out> [seed]
# More long ones than people ask for, so that there are enough of each kind to say how long they take.
import copy, json, math, random, sys

TR = dict(
    istanbul=(41.0082, 28.9784, 6), ankara=(39.9334, 32.8597, 4), izmir=(38.4237, 27.1428, 3), bursa=(40.1885, 29.0610, 2),
    antalya=(36.8969, 30.7133, 2), adana=(37.0000, 35.3213, 2), gaziantep=(37.0662, 37.3833, 2), konya=(37.8746, 32.4932, 2),
    samsun=(41.2867, 36.3300, 1), trabzon=(41.0027, 39.7168, 1), erzurum=(39.9043, 41.2679, 1), diyarbakir=(37.9144, 40.2306, 1),
    van=(38.5012, 43.3730, 1), edirne=(41.6771, 26.5557, 1),
)  # fmt: skip
ABROAD = dict(
    sofia=(42.6977, 23.3219), plovdiv=(42.1354, 24.7453), thessaloniki=(40.6401, 22.9444), bucuresti=(44.4268, 26.1025),
    beograd=(44.7866, 20.4489), wien=(48.2082, 16.3738), muenchen=(48.1372, 11.5755), berlin=(52.5200, 13.4050),
    stuttgart=(48.7758, 9.1829), rotterdam=(51.9244, 4.4777),
)  # fmt: skip
# (kind, share of 100): in Türkiye by distance as the crow flies, or across the border
SHARES = [("car < 30 km", 25), ("car 30-600 km", 25), ("car 600-1400 km", 10), ("Istanbul-Ankara", 5), ("Sofia-Istanbul", 5),
          ("Berlin-Istanbul", 5), ("other border", 10), ("bike", 8), ("walk", 7)]  # fmt: skip


def km(a, b):
    y = math.radians((a[0] + b[0]) / 2)
    return 111.2 * math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(y))


def near(rand, at, low, high):
    """A point between `low` and `high` km from `at`."""
    d, turn = rand.uniform(low, high) / 111.2, rand.uniform(0, 2 * math.pi)
    return at[0] + d * math.cos(turn), at[1] + d * math.sin(turn) / math.cos(math.radians(at[0]))


def city(rand, fits=lambda at: True):
    of = [at for at in TR.values() if fits(at)]
    return rand.choices(of, [at[2] for at in of])[0] if of else None


def trip(rand, kind):
    a = city(rand)
    if kind == "bike":
        a = near(rand, a, 0, 4)
        return a, near(rand, a, 1, 15)
    if kind == "walk":
        a = near(rand, a, 0, 2)
        return a, near(rand, a, 0.5, 3)
    if kind == "car < 30 km":
        a = near(rand, a, 0, 6)
        return a, near(rand, a, 3, 25)
    if kind in ("car 30-600 km", "car 600-1400 km"):
        low, high = (60, 580) if kind == "car 30-600 km" else (610, 1390)
        b = None
        while b is None:
            a = city(rand)
            b = city(rand, lambda at: low < km(a, at) < high)
    elif kind == "Istanbul-Ankara":
        a, b = TR["istanbul"], TR["ankara"]
    elif kind == "Sofia-Istanbul":
        a, b = ABROAD["sofia"], TR["istanbul"]
    elif kind == "Berlin-Istanbul":
        a, b = ABROAD["berlin"], TR["istanbul"]
    else:
        a, b = rand.choice([ABROAD[x] for x in ABROAD if x not in ("sofia", "berlin")]), city(rand)
    if rand.random() < 0.5:
        a, b = b, a
    return near(rand, a, 0, 6), near(rand, b, 0, 6)


def route(rand, templates, kind):
    call = copy.deepcopy(templates[kind if kind in ("bike", "walk") else "car"])
    ends = trip(rand, kind)
    body = call["calls"][0]["body"]
    body["locations"] = [{**old, "lat": round(at[0], 6), "lon": round(at[1], 6)} for old, at in zip(body["locations"], ends, strict=True)]
    call["kind"] = call["calls"][0]["kind"] = f"TR {kind}"
    return call


if __name__ == "__main__":
    mix = json.load(open(sys.argv[1]))
    rand = random.Random(int(sys.argv[3]) if len(sys.argv) > 3 else 1)
    templates = {k: next(a for a in mix["route"] if a["kind"].startswith(k)) for k in ("bike", "walk", "car")}
    own = mix["route"]
    # (exactly the shares in every 100, in a random order)
    kinds = []
    while len(kinds) < len(own) // 4:
        hundred = [k for k, n in SHARES for _ in range(n)]
        rand.shuffle(hundred)
        kinds += hundred
    mix["route"] = [x for i in range(0, len(own) - 3, 4) for x in (*own[i : i + 4], route(rand, templates, kinds[i // 4]))]
    json.dump(mix, open(sys.argv[2], "w"))
    kinds = [a["kind"] for a in mix["route"]]
    print({k: kinds.count(k) for k in sorted(set(kinds)) if k.startswith("TR")}, "of", len(kinds))
