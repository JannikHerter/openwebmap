# glibc malloc arenas of a running valhalla_service: how many, and how much memory each
# holds. A 64 MiB heap starts with glibc's heap_info, whose first field points to its arena,
# so the heaps can be grouped by arena (smaps alone only shows the heaps). Reads the
# process's memory, so it needs CAP_SYS_PTRACE in the container; read-only:
#
#   docker exec --privileged -u 0 -i <container> python3 - < scripts/bench/valhalla-arenas.py
import os
import struct

HEAP = 64 << 20  # glibc's HEAP_MAX_SIZE on 64-bit

pid = next(
    d
    for d in os.listdir("/proc")
    if d.isdigit() and open(f"/proc/{d}/comm").read().startswith("valhalla_serv")
)
maps, cur = [], None
for line in open(f"/proc/{pid}/smaps"):
    p = line.split()
    if not p[0].endswith(":"):
        a, b = (int(x, 16) for x in p[0].split("-"))
        cur = {"a": a, "b": b, "perm": p[1], "name": p[5] if len(p) > 5 else "", "kb": {}}
        maps.append(cur)
    elif cur is not None and len(p) > 1 and p[1].isdigit():
        cur["kb"][p[0][:-1]] = int(p[1])


def mb(ms, key):
    return sum(m["kb"].get(key, 0) for m in ms) // 1024


heaps = [m for m in maps if m["name"] == "" and m["perm"] == "rw-p" and m["a"] % HEAP == 0]
arenas = {}
with open(f"/proc/{pid}/mem", "rb") as mem:
    for h in heaps:
        mem.seek(h["a"])
        arena = struct.unpack("<Q", mem.read(8))[0]
        arenas.setdefault(arena, []).append(h)
threads = len(os.listdir(f"/proc/{pid}/task"))
print(f"{threads} threads, {len(heaps)} heaps in {len(arenas)} arenas (+ the main arena)")
print(f"total anonymous {mb(maps, 'Anonymous')} MB, huge pages {mb(maps, 'AnonHugePages')} MB")
for hs in sorted(arenas.values(), key=lambda hs: -mb(hs, "Anonymous")):
    print(f"  arena: {len(hs):2} heaps, {mb(hs, 'Anonymous'):5} MB, huge pages {mb(hs, 'AnonHugePages'):5} MB")
main = [m for m in maps if m["name"] == "[heap]"]
print(f"main arena ([heap]): {mb(main, 'Anonymous')} MB")
rest = [m for m in maps if m["name"] == "" and m not in heaps]
print(f"other anonymous mappings (large blocks, stacks): {mb(rest, 'Anonymous')} MB")
