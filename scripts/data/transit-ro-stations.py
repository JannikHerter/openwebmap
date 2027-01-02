#!/usr/bin/env python3
"""The positions of Romania's stations for transit-ro-gtfs.py, whose timetables have none.

    transit-ro-stations.py SOURCES TABLE COMPANY.xml[.gz]…

Writes TABLE (transit-ro-stations.csv) again, for the stations in the timetables, and prints which
stay without a position and how the result compares with OpenStreetMap. Run by hand, not by the
import: stations hardly move. SOURCES is a folder with

- rinf.csv       ERA's register: uopid,name,type,lat,long of the era:OperationalPoint in Romania
                 (https://graph.data.era.europa.eu/repositories/rinf-plus, SPARQL)
- wikidata.csv   i,iLabel,c of everything that is a railway station (Q55488) in Romania (Q218), with
                 its coordinate (query.wikidata.org)
- aiga.json      [[name, lat, lon], …]: the "Staţia …", "Halta …" and "Gara …" of the military's
                 Denumiri geografice (inspire.geomil.ro, GN_View)
- geonames.zip   RO.zip of https://download.geonames.org/export/dump/
- osm.jsonl      the railway lines of Photon's dump of Romania (its JSON Lines, one place each):
                 zstdcat romania.jsonl.zst | grep -a '"railway"' >osm.jsonl

OpenStreetMap is a filter here: no position is taken from it (its licence, the ODbL, doesn't fit
the table), but it decides about others'. Points within COPY_KM of its point were probably
copied from it and aren't used, and a position far from it needs other evidence.

The stations of other countries, which the register's Romanian part lacks, keep the row they have.
"""
import collections
import csv
import gzip
import json
import math
import os
import re
import statistics
import sys
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

COPY_KM = 0.01
NEAR_KM = 1  # two sources that agree
CONFIRMED_KM = 0.3
FAR_KM = 2  # from OpenStreetMap's station of that name: wrong, unless three sources agree
ONE_NAME_KM = 5  # a name found farther than this from the register's point is another place
# The line through the air to the next station against the track: what a position may be off by when
# OpenStreetMap disagrees too, and how much longer it may be at all
SLACK_KM = 0.8
CONTRADICTION_KM = 2.1
SPREAD_M = 150  # of the next stations' shifts
# The register's own point is taken instead of the shifted one when it fits the tracks this much better.
# Of the 503 stations with a better position it is the right one in 14 of 23 cases then, with 0.1 km
# in a third
SHIFT_KM = 0.3


def distance(a, b):
    p = math.pi / 180
    h = math.sin((b[0] - a[0]) * p / 2) ** 2 + math.cos(a[0] * p) * math.cos(b[0] * p) * math.sin((b[1] - a[1]) * p / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def key(name):
    """A name without accents and the words for the kind of station."""
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    text = re.sub(r"\((iiik|\d+)\)|\bgr\.? ?a\b", " ", text)
    text = re.sub(r"\b(gara|halta|hc|hm|h|hcv|po|pm|statia|feroviara|cfr|railway|station|train|p\.? ?o|p\.? ?m)\b\.?", " ", text)
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def clean(name):
    """The name for people: "Bădila h." is Bădila, "TEIŞ" Teiș."""
    name = re.sub(r"\s+", " ", name).strip().translate(str.maketrans("şţŞŢ", "șțȘȚ"))
    kind = r"\s*(\((\d+|IIIK|\d+ ?km)\)|\b(h|hc|hcv|hm|pam)\b[.,]*|\bP\. ?[OM]\b\.?|\bP[OM]\b\.?|\bGr\.? ?A$|\bPag\.)$"
    while (shorter := re.sub(kind, "", name, flags=re.I).strip()) and shorter != name:
        name = shorter
    return name.title() if name.isupper() and name.isalpha() and len(name) > 3 else name


class Tracks:
    """What the timetables say: names, how many trains stop, and the track between neighbours in km."""

    def __init__(self, paths):
        self.names, self.stops = {}, collections.Counter()
        self.km, self.next = {}, collections.defaultdict(set)
        for path in paths:
            with (gzip.open if path.endswith(".gz") else open)(path) as src:
                trains = ET.parse(src).getroot().iter("Tren")
            for train in trains:
                sections = train.findall("Trase/Trasa/ElementTrasa")
                for n, section in enumerate(sections):
                    a, b = section.get("CodStaOrigine"), section.get("CodStaDest")
                    self.names.setdefault(a, section.get("DenStaOrigine"))
                    self.names.setdefault(b, section.get("DenStaDestinatie"))
                    if n in (0, len(sections) - 1) or section.get("TipOprire") in "CA":
                        self.stops[a] += 1
                    if a != b:
                        self.next[a].add(b)
                        self.next[b].add(a)
                        pair = frozenset((a, b))
                        self.km[pair] = min(self.km.get(pair, 1e9), int(section.get("Km")) / 1000)

    def excess(self, code, point, points):
        """Per neighbour, by how many km the line through the air is longer than the track."""
        return [distance(point, points[n]) - self.km[frozenset((code, n))] for n in self.next[code] if n in points]

    def around(self, code, points, most=25):
        """The next stations with a position along the tracks: {code: km}."""
        found, queue, seen = {}, [(0, code)], set()
        while queue:
            queue.sort()
            km, at = queue.pop(0)
            if at in seen:
                continue
            seen.add(at)
            if at != code and at in points:
                found[at] = km
            elif km < most:
                queue += [(km + self.km[frozenset((at, n))], n) for n in self.next[at] if n not in seen]
        return found


def sources(folder):
    """The register's points by code; Wikidata's, the military's, GeoNames' and OpenStreetMap's by name."""
    def file(name):
        return open(os.path.join(folder, name), encoding="utf-8", newline="")

    with file("rinf.csv") as src:
        rinf = {r["uopid"][2:]: (float(r["lat"]), float(r["long"])) for r in csv.DictReader(src) if r["uopid"].startswith("RO")}
    wikidata, aiga, osm = (collections.defaultdict(set) for _ in range(3))
    with file("wikidata.csv") as src:
        for r in csv.DictReader(src):
            if r["c"]:
                lon, lat = map(float, r["c"][6:-1].split())
                wikidata[key(r["iLabel"])].add((r["i"], lat, lon))
    with file("aiga.json") as src:
        for name, lat, lon, *_ in json.load(src):
            if name.split()[0] in ("Staţia", "Halta", "Gara"):
                aiga[key(name.split(" ", 1)[1])].add((lat, lon))
    with file("osm.jsonl") as src:
        for line in src:
            content = json.loads(line)["content"]
            for place in content if isinstance(content, list) else [content]:
                if place["osm_key"] == "railway" and place["osm_value"] in ("station", "halt", "stop"):
                    for name in set(place.get("name", {}).values()):
                        osm[key(name)].add(tuple(reversed(place["centroid"])))
    geonames = collections.defaultdict(set)
    with zipfile.ZipFile(os.path.join(folder, "geonames.zip")) as z:
        for line in z.read("RO.txt").decode().splitlines():
            row = line.split("\t")
            point = float(row[4]), float(row[5])
            # a point rounded to a minute of arc is up to 1 km off
            if row[7].startswith("RST") and not all(abs(v * 60 - round(v * 60)) < 0.02 for v in point):
                for name in {key(name) for name in (row[1], *row[3].split(","))} - {""}:
                    geonames[name].add(point)
    return rinf, {k: {p[1:] for p in v} for k, v in wikidata.items()}, aiga, geonames, osm


class Table:
    def __init__(self, folder, tracks):
        self.tracks = tracks
        self.rinf, self.wikidata, self.aiga, self.geonames, self.osm = sources(folder)
        self.codes = [c for c in self.rinf if c in tracks.next]
        self.name = {c: key(tracks.names[c]) for c in self.codes}
        self.same_name = collections.Counter(self.name[c] for c in self.codes if tracks.stops[c])
        self.only = {c for c in self.codes if tracks.stops[c] and self.same_name[self.name[c]] == 1}
        self.known = {}  # code: {source: point}
        for code in self.codes:
            self.known[code] = self.by_name(code) if tracks.stops[code] else {}
        self.shift = {c: self.offset(c, next(iter(k.values()))) for c, k in self.known.items() if k}
        self.points, self.source = {}, {}

    def off(self, code, point):
        """km to the nearest station of this name in OpenStreetMap, None without one or when it has fewer
        places of the name than there are stations: which one it lacks isn't known."""
        spots = []
        for p in sorted(self.osm.get(self.name[code], ())):
            if all(distance(p, q) > NEAR_KM for q in spots):
                spots.append(p)
        if len(spots) < self.same_name[self.name[code]]:
            return None
        return min((distance(point, p) for p in self.osm[self.name[code]]), default=None)

    def copied(self, code, point):
        return any(distance(point, p) < COPY_KM for p in self.osm.get(self.name[code], ()))

    def confirmed(self, code):
        off = self.off(code, self.points[code])
        return off is not None and off <= NEAR_KM

    def by_name(self, code):
        at, found = self.rinf[code], {}
        near = [p for p in self.aiga.get(self.name[code], ()) if distance(p, at) < ONE_NAME_KM]
        if len(near) == 1:
            found["aiga"] = near[0]
        near = list(self.wikidata.get(self.name[code], ()))
        if len(near) == 1 and code in self.only and distance(near[0], at) < ONE_NAME_KM and not self.copied(code, near[0]):
            found["wikidata"] = near[0]
        return found

    def far_by_name(self, code):
        """The only point of the name, though far from the register's: one of the two is wrong."""
        found = {}
        for source, points in (("aiga", self.aiga), ("wikidata", self.wikidata)):
            near = list(points.get(self.name[code], ()))
            if len(near) == 1 and code in self.only and distance(near[0], self.rinf[code]) >= ONE_NAME_KM and not self.copied(code, near[0]):
                found[source] = near[0]
        return found

    def offset(self, code, point):
        """Metres north and east from the point to the register's."""
        at = self.rinf[code]
        return (at[0] - point[0]) * 111200, (at[1] - point[1]) * 111200 * math.cos(math.radians(point[0]))

    def shifted(self, code):
        """The register's point without the shift that the five next stations agree on."""
        at, seen, queue, near = self.rinf[code], {code}, [code], []
        for current in queue:
            if len(near) >= 5 or len(seen) > 150:
                break
            for n in sorted((n for n in self.tracks.next[current] if n in self.rinf), key=lambda n: (distance(self.rinf[n], at), n)):
                if n not in seen:
                    seen.add(n)
                    queue.append(n)
                    if n in self.shift and distance(self.rinf[n], at) < 30:
                        near.append(self.shift[n])
        near = near[:5]
        if len(near) < 3:
            return None
        north, east = (statistics.median(s[n] for s in near) for n in (0, 1))
        if statistics.median(math.hypot(s[0] - north, s[1] - east) for s in near) >= SPREAD_M:
            return None
        lat = at[0] - north / 111200
        return lat, at[1] - east / 111200 / math.cos(math.radians(lat))

    def too_long(self, code, point):
        return sum(max(0, e) for e in self.tracks.excess(code, point, self.points))

    def choose(self):
        candidates = {}
        for code in self.codes:
            found = dict(self.known[code])
            if moved := self.shifted(code):
                found["rinf-shifted"] = moved
            found["rinf"] = self.rinf[code]
            if self.tracks.stops[code]:
                found |= self.far_by_name(code)
            candidates[code] = found
            self.source[code] = next(iter(found))
            self.points[code] = found[self.source[code]]
        for _ in range(6):  # until nothing changes
            changed = False
            for code in sorted(candidates, key=lambda c: (-self.too_long(c, self.points[c]), c)):
                now = self.too_long(code, self.points[code])
                fits = {s: self.too_long(code, p) for s, p in candidates[code].items()}
                best = min(fits, key=lambda s: round(fits[s], 1))
                # Measured where the position is known: the shifted point is the better one unless the
                # original fits the tracks this much better
                if self.source[code] == "rinf-shifted" and fits["rinf"] < now - SHIFT_KM:
                    best = "rinf"
                elif now <= CONTRADICTION_KM or fits[best] >= now - 0.3 or self.confirmed(code):
                    continue
                if best != self.source[code]:
                    changed = True
                    self.source[code], self.points[code] = best, candidates[code][best]
            if not changed:
                break
        # where sources agree, theirs
        for code, found in candidates.items():
            found = {s: p for s, p in found.items() if s != "rinf-shifted"}
            votes = {s: sum(distance(p, q) < NEAR_KM for q in found.values()) for s, p in found.items()}
            best = max(votes, key=votes.get)
            if votes[best] > 1:
                self.source[code], self.points[code] = best, found[best]

    def agreeing(self, code):
        """How many sources have a point near the one chosen (the register's two are one)."""
        others = {**self.known[code], **self.far_by_name(code), "rinf": self.rinf[code]}
        others |= {f"geonames {n}": p for n, p in enumerate(self.exact(code))}
        return len({s.split()[0] for s, p in others.items() if distance(p, self.points[code]) < NEAR_KM})

    def exact(self, code):
        near = self.geonames.get(self.name[code], ())
        return sorted(p for p in near if distance(p, self.rinf[code]) < 12 and not self.copied(code, p))

    def check(self):
        """Takes out the positions that the evidence speaks against. Returns {code: why}."""
        out = {}
        for code in self.codes:
            off = self.off(code, self.points[code])
            if off is not None and off > FAR_KM and self.agreeing(code) < 3:
                out[code] = f"{off:.1f} km from OpenStreetMap's"
        for code in out:
            del self.points[code]
        while True:
            doubtful = {}
            for code, point in self.points.items():
                off, excess = self.off(code, point), self.tracks.excess(code, point, self.points)
                if off is not None and off <= NEAR_KM:
                    continue
                if off is None or self.agreeing(code) > 1:
                    against = [e for e in excess if e > CONTRADICTION_KM]
                else:  # neither the tracks nor OpenStreetMap agree; the tracks may also be much longer
                    against = [e for e in excess if abs(e) > SLACK_KM]
                if against:
                    doubtful[code] = (len(against) / len(excess), sum(map(abs, against)), code)
            if not doubtful:
                return out
            worst = max(doubtful, key=doubtful.get)
            excess = max(self.tracks.excess(worst, self.points[worst], self.points), key=abs)
            out[worst] = f"{abs(excess):.1f} km {'farther from' if excess > 0 else 'nearer to'} the next station than the track is long"
            del self.points[worst]

    def rescue(self, out):
        """Another point for a station without a position, or with one from the register that the tracks speak
        against: GeoNames', or one that a source has under a similar name ("Târgu Mureş" for Târgu Mureș
        Nord) and OpenStreetMap confirms. The tracks have to bear it out: to all next stations that have a
        position by name, to at least two in all and to all but one."""
        def wrong(code):
            return code in out or self.source[code].startswith("rinf") and not self.confirmed(code) and \
                max(self.tracks.excess(code, self.points[code], self.points), default=0) > SLACK_KM

        for code in [c for c in self.codes if self.tracks.stops[c] and wrong(c)]:
            words = {w for w in self.name[code].split() if len(w) > 4}
            points = [("geonames", p) for p in self.exact(code)]
            for source in ("aiga", "wikidata", "geonames"):
                for name, found in sorted(getattr(self, source).items()):
                    if words & set(name.split()):
                        points += [(source, p) for p in sorted(found) if (self.off(code, p) or 9) < CONFIRMED_KM and not self.copied(code, p)]
            around = self.tracks.around(code, self.points)
            fitting = {}
            for source, point in points:
                fits = {n: distance(point, self.points[n]) < km * 1.03 + 0.3 for n, km in around.items()}
                straight = any(distance(point, self.points[n]) > km * 0.75 for n, km in around.items())
                off = self.off(code, point)
                if sum(fits.values()) >= max(2, len(fits) - 1) and straight and (off is None or off < NEAR_KM) \
                        and all(ok for n, ok in fits.items() if not self.source[n].startswith("rinf")):
                    fitting.setdefault(point, source)
            if fitting and all(distance(p, q) < CONFIRMED_KM for p in fitting for q in fitting):
                self.points[code], self.source[code] = next(iter(fitting.items()))
                out.pop(code, None)


def main():
    folder, path, *files = sys.argv[1:]
    tracks = Tracks(files)
    table = Table(folder, tracks)
    table.choose()
    out = table.check()
    table.rescue(out)

    with open(path, encoding="utf-8", newline="") as src:
        before = {r["code"]: r for r in csv.DictReader(src)}
    rows, halts, names = [], {}, collections.Counter()
    stops = [c for c in tracks.names if tracks.stops[c]]
    for code in stops:
        name, raw = clean(tracks.names[code]), tracks.names[code]
        names[name] += 1
        halts[code] = name, bool(re.search(r"\bh(c|cv)?[.,]", raw[len(name) - 1:], re.I))
    for code in stops:
        name, halt = halts[code]
        if names[name] > 1 and halt:
            name += " (haltă)"
        if code not in table.rinf:
            old = before.get(code) or sys.exit(f"{tracks.names[code]} ({code}) isn't in the register: add a row by hand")
            rows.append([old[k] for k in ("code", "name", "lat", "lon", "source")])
        elif code in table.points:
            lat, lon = table.points[code]
            rows.append([code, name, f"{lat:.5f}", f"{lon:.5f}", table.source[code]])
        else:
            rows.append([code, name, "", "", ""])
    rows.sort(key=lambda r: (len(r[0]), r[0]))
    with open(path, "w", encoding="utf-8", newline="") as dst:
        csv.writer(dst, lineterminator="\n").writerows([["code", "name", "lat", "lon", "source"], *rows])

    print(len(rows), "stations:", dict(collections.Counter(r[4] or "none" for r in rows)))
    for source in ("aiga", "wikidata", "geonames", "rinf-shifted", "rinf", None):
        off = [table.off(c, table.points[c]) for c in stops if c in table.points and source in (None, table.source[c])]
        known = sorted(d for d in off if d is not None)
        print(f"{source or 'all'}: {sum(d <= 0.5 for d in known)} within 500 m of OpenStreetMap's, {sum(0.5 < d <= 2 for d in known)} within 2 km, "
              f"{sum(d > 2 for d in known)} farther, {len(off) - len(known)} not in it, median {statistics.median(known or [0]) * 1000:.0f} m")
    for code in sorted((c for c in out if tracks.stops[c]), key=lambda c: (-tracks.stops[c], c)):
        print(f"without: {tracks.names[code]} ({code}), {tracks.stops[code]} trains: {out[code]}")


if __name__ == "__main__":
    main()
