"""Questions inside Great Britain, for europe.py: kind, from, to, time (epoch), arrive by."""
import math, random
r = random.Random(42)
CITY = dict(gblon=[(51.507, -0.128, 14)], gbman=[(53.480, -2.243, 10)], gbedi=[(55.950, -3.190, 7)], gbcar=[(51.480, -3.180, 6)],
            gbcity=[(52.480, -1.899, 9), (53.797, -1.548, 8), (55.859, -4.251, 8), (53.405, -2.980, 7), (51.455, -2.588, 6), (54.974, -1.613, 7), (52.954, -1.150, 6)])
RURAL = [(54.60, -3.13), (52.24, -3.38), (57.48, -4.22), (50.55, -4.14), (54.31, -2.20), (52.75, 0.40), (55.60, -2.43), (53.05, -3.80)]
BIG = [(51.507, -0.128), (53.480, -2.243), (52.480, -1.899), (55.950, -3.190), (51.480, -3.180), (53.797, -1.548), (51.455, -2.588), (54.974, -1.613), (52.630, 1.297), (50.376, -4.143), (55.859, -4.251)]
def near(p, km):
    a, d = r.uniform(0, 2 * math.pi), km * math.sqrt(r.random())
    return p[0] + d / 111.2 * math.sin(a), p[1] + d / 111.2 / math.cos(math.radians(p[0])) * math.cos(a)
def when(): return 1799020800 + 86400 * r.randrange(0, 9) + 60 * r.randrange(6 * 60, 22 * 60)  # 4 to 12 January 2027
def say(k, a, b): print(k, *(f"{x:.5f}" for x in (*a, *b)), when(), int(r.random() < .3))
for k, cs in CITY.items():
    for i in range(40 if k in ("gblon", "gbcity") else 25):
        *c, km = cs[i % len(cs)]; say(k, near(c, km), near(c, km))
for i in range(30): c = RURAL[i % len(RURAL)]; say("gbrural", near(c, 15), near(c, 25))
for i in range(30): c = BIG[i % len(BIG)]; say("gbmid", near(c, 8), near(c, 80))
for i in range(30): a, b = r.sample(BIG, 2); say("gblong", near(a, 5), near(b, 5))
