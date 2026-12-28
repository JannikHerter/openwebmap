"""mem.py OUT NAME=CGROUP…: every 10 s MOTIS' own memory, the timetable's pages in the cache, pages read again, bytes read from disk."""
import sys, time
out = open(sys.argv[1], "w", buffering=1); s = [x.split("=", 1) for x in sys.argv[2:]]
print("t name anon_mib file_mib refault_mib read_mib oom", file=out)
while True:
    for n, c in s:
        try:
            m = dict(l.split() for l in open(c + "/memory.stat")); rd = sum(int(f[7:]) for l in open(c + "/io.stat") for f in l.split() if f.startswith("rbytes=")); e = dict(l.split() for l in open(c + "/memory.events"))
            print(int(time.time()), n, int(m["anon"]) >> 20, int(m["file"]) >> 20, int(m["workingset_refault_file"]) >> 8, rd >> 20, e["oom_kill"], file=out)
        except OSError: pass
    time.sleep(10)
