"""Downloads the European feeds of Transitous' live config (their published copies) and unpacks
each with transit-prepare-feed.py into OUT/<id>.tar.zst. Raw zips stay in RAW."""
import os, re, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
EU = set("ad al at ba be bg by ch cy cz de dk ee es fi fo fr gb gr hr hu ie im is it li lt lu lv mc md me mk mt nl no pl pt ro rs ru se si sk sm tr ua va xk eu gi je gg".split())
base, raw, out, first, days = sys.argv[1:6]
os.makedirs(raw, exist_ok=True); os.makedirs(out, exist_ok=True)
hdr = {"User-Agent": "gtfs-import-measurement/1.0 (one-time download)"}
def get(url, path):
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=hdr), timeout=120) as r, open(path + ".part", "wb") as f:
                while b := r.read(1 << 20): f.write(b)
            os.rename(path + ".part", path); return True
        except Exception as e:
            err = e; time.sleep(5 * (i + 1))
    print("FAILED", url, err, flush=True); return False
get(base + "data/config.yml", raw + "/config.yml")
cfg = open(raw + "/config.yml", encoding="utf-8").read()
feeds = [(i, p) for i, p in re.findall(r"^    ([^\s:]+):\n      path: (\S+)$", cfg, re.M) if i[:2].lower() in EU]
print(len(feeds), "feeds", flush=True)
t = time.time()
def dl(f):
    i, p = f
    dst = f"{raw}/{i}.gtfs.zip"
    return os.path.exists(dst) or get(base + urllib.parse.quote(urllib.parse.unquote(p)), dst)
with ThreadPoolExecutor(3) as ex: ok = list(ex.map(dl, feeds))
print(f"downloaded {sum(ok)} in {time.time()-t:.0f} s", flush=True)
def prep(f):
    i, _ = f
    z, d = f"{raw}/{i}.gtfs.zip", f"{out}/{i}"
    if not os.path.exists(z): return f"{i}: missing"
    r = subprocess.run([sys.executable, "-I", "scripts/data/transit-prepare-feed.py", z, d, "--first-day", first, "--days", days], capture_output=True, text=True)
    note = ""
    if r.returncode:
        note = " NOT PREPARED, unpacked whole: " + r.stderr.strip()[-200:]
        os.makedirs(d, exist_ok=True)
        if subprocess.run(["unzip", "-qoj", z, "-d", d]).returncode > 1: return f"{i}: broken zip"
    n = sum(os.path.getsize(os.path.join(d, x)) for x in os.listdir(d))
    st = os.path.join(d, "stop_times.txt")
    s = os.path.getsize(st) if os.path.exists(st) else 0
    subprocess.run(f'tar -C "{out}" -cf - "{i}" | zstd -q -3 -o "{out}/{i}.tar.zst" && rm -rf "{d}"', shell=True, check=True)
    return f"{i}\t{n}\t{s}\t" + " ".join(r.stdout.split())[:300] + note
t = time.time()
big = sorted(feeds, key=lambda f: -os.path.getsize(f"{raw}/{f[0]}.gtfs.zip") if os.path.exists(f"{raw}/{f[0]}.gtfs.zip") else 0)
with ThreadPoolExecutor(4) as ex:
    with open(out + "/feeds.tsv", "w") as f:
        for l in ex.map(prep, big): print(l, file=f); print(l, flush=True)
print(f"prepared in {time.time()-t:.0f} s")
