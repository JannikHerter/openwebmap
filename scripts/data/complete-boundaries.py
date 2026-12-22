"""Complete country outlines in download.sh from the extract and just its missing members."""

import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime
from pathlib import Path


def timestamp(value):
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")


def objects(path, as_of=None):
    # Keep one object at a time. Even a small set of borders has many nodes.
    events = ET.iterparse(path, events=("start", "end"))
    _, root = next(events)
    if root.tag != "osm":
        raise ValueError(f"{path}: expected OSM XML")
    for event, obj in events:
        if event != "end":
            continue
        if obj.tag == "remark":
            raise ValueError(f"Overpass error: {obj.text}")
        if obj.tag == "meta" and as_of:
            if timestamp(obj.attrib["osm_base"]) < as_of:
                raise ValueError("Overpass data is older than the road extracts")
            as_of = None
        if obj.tag in ("way", "node", "relation"):
            if obj.get("visible", "true") != "true" or obj.get("action") == "delete":
                raise ValueError(f"deleted {obj.tag} in country outlines")
            yield obj, int(obj.attrib["id"])
            root.clear()
    if as_of:
        raise ValueError("no Overpass replication time")


def outlines(expected):
    borders, points = {}, set()
    for obj, rid in objects("roots.osm"):
        tags = {t.get("k"): t.get("v") for t in obj.findall("tag")}
        if (obj.tag != "relation" or rid not in expected or rid in borders
                or tags.get("admin_level") != "2" or tags.get("ISO3166-1") != expected[rid]):
            raise ValueError(f"unexpected country relation {rid}, check regions.sh")
        ways = {}
        for member in obj.findall("member"):
            kind, role, ref = member.get("type"), member.get("role"), int(member.attrib["ref"])
            if kind == "way" and role in ("inner", "outer"):
                if ref in ways:
                    raise ValueError(f"duplicate way {ref} in {expected[rid]}")
                ways[ref] = role
            elif kind == "node":
                points.add(ref)
            elif kind != "relation" or role != "subarea":
                raise ValueError(f"unsupported member of {expected[rid]}: {kind} {ref} as {role}")
        if "outer" not in ways.values():
            raise ValueError(f"no outer boundary ways for {expected[rid]}")
        borders[rid] = ways
    if borders.keys() != expected.keys():
        raise ValueError("missing country relations")
    return borders, points


def request(ways, nodes):
    endpoint = os.environ["OSM_BOUNDARY_OVERPASS"]
    missing = f"missing country outline members ({len(ways)} ways, {len(nodes)} nodes)"
    if endpoint == "offline":
        raise ValueError(missing)
    date = Path("date").read_text().strip()
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", date):
        raise ValueError(f"{missing}, need a common replication timestamp. Re-merge dated extracts.")
    as_of = timestamp(date)
    print(f"==> {missing}, requesting them at {date}", flush=True)
    query = f'[out:xml][timeout:120][date:"{date}"];('
    if ways:
        query += "way(id:" + ",".join(map(str, sorted(ways))) + ");node(w);"
    if nodes:
        query += "node(id:" + ",".join(map(str, sorted(nodes))) + ");"
    Path("members.ql").write_text(query + ");out body;")
    subprocess.run([
        "curl", "-fsSL", "--proto", "=https", "--compressed", "--connect-timeout", "20",
        "--max-time", "190", "-A", "OpenWebMap-data-scripts/1.0 (openwebmap.org)",
        "--data-urlencode", "data@members.ql", "-o", "members.osm", "--", endpoint,
    ], check=True)
    return as_of


def check_location(obj, key):
    for field, limit in (("lat", 90), ("lon", 180)):
        value = obj.get(field, "")
        if not re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", value) or abs(float(value)) > limit:
            raise ValueError(f"invalid {field} for node {key}")


def patch_object(obj, key):
    # Keep only the fields of an Overpass 'out body' response. In particular,
    # supplementary metadata must never change the version of a local object.
    clean = ET.Element(obj.tag, id=str(key))
    if obj.tag == "node":
        clean.set("lat", obj.attrib["lat"])
        clean.set("lon", obj.attrib["lon"])
    else:
        for nd in obj.findall("nd"):
            ET.SubElement(clean, "nd", ref=str(int(nd.attrib["ref"])))
    for tag in obj.findall("tag"):
        ET.SubElement(clean, "tag", k=tag.attrib["k"], v=tag.attrib["v"])
    return ET.tostring(clean, encoding="utf-8") + b"\n"


def complete(borders, points, expected):
    wanted = set().union(*borders.values())
    ways, nodes = {}, set()

    def add(obj, key):
        if obj.tag == "node":
            if key in nodes:
                return False  # a missing way can share a node with a local way
            check_location(obj, key)
            nodes.add(key)
        elif obj.tag == "way" and key in wanted and key not in ways:
            refs = [int(nd.attrib["ref"]) for nd in obj.findall("nd")]
            if len(refs) < 2:
                raise ValueError(f"incomplete way {key}")
            points.update(refs)
            ways[key] = (refs[0], refs[-1])
        else:
            raise ValueError(f"unexpected {obj.tag} {key} in boundary geometry")
        return True

    for obj, key in objects("geometry.osm"):
        add(obj, key)
    if wanted != ways.keys() or not points <= nodes:
        as_of = request(wanted - ways.keys(), points - nodes)
        # Never let a supplementary response replace an existing object.
        with open("patch.osm", "wb") as patch:
            patch.write(b'<osm version="0.6">\n')
            received = set()
            for obj, key in objects("members.osm", as_of):
                if (obj.tag, key) in received:
                    raise ValueError(f"duplicate {obj.tag} {key} in Overpass response")
                received.add((obj.tag, key))
                if add(obj, key):
                    patch.write(patch_object(obj, key))
            patch.write(b"</osm>\n")
    if wanted != ways.keys() or points != nodes:
        raise ValueError("incomplete or unexpected country boundary members")
    for rid, members in borders.items():
        # A hole cannot close a gap in an outer ring (or vice versa).
        degrees = Counter((role, node) for way, role in members.items() for node in ways[way])
        if any(degree % 2 for degree in degrees.values()):
            raise ValueError(f"open country outline for {expected[rid]}")
    print(f"==> Checked {len(borders)} country outlines, {len(ways)} ways, {len(nodes)} nodes")


def main(action, directory, *countries):
    os.chdir(directory)
    expected = {int(rid): code.upper() for code, rid in (s.split(":") for s in countries)}
    if not countries or len(expected) != len(countries):
        raise ValueError("missing or duplicate country relations")
    borders, points = outlines(expected)
    if action == "members":
        with open("members.ids", "w") as ids:
            for key in sorted(points):
                print(f"n{key}", file=ids)
            for key in sorted(set().union(*borders.values())):
                print(f"w{key}", file=ids)
    elif action == "complete":
        complete(borders, points, expected)
    else:
        raise ValueError(action)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (ValueError, KeyError, ET.ParseError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"country outlines: {error}")
