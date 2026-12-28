"""lines.py OUT MOTIS: perf's addresses as functions and source lines, side by side for the servers. Same questions, so more samples = more CPU."""
import collections, glob, json, re, subprocess, sys
out, binary = sys.argv[1:]; S = collections.defaultdict(lambda: collections.defaultdict(collections.Counter)); sym = {}
for f in glob.glob(out + "/*.ips"):
    g, s, _, _ = f.rsplit("/", 1)[1].split(".")
    for l in open(f):
        n, ip, *name = l.split(None, 2); S[g][s][ip] += int(n); sym[ip] = name[0].strip() if name else "?"
user = [ip for ip in sym if not ip.startswith("ffff")]
p = subprocess.run(["addr2line", "-a", "-i", "-f", "-C", "-e", binary], input="\n".join("0x" + i for i in user), capture_output=True, text=True).stdout
chain = {}; cur = None; L = []
for l in p.splitlines():
    if re.fullmatch(r"0x[0-9a-f]+", l): cur = chain.setdefault(l[2:].lstrip("0"), [])
    else: cur.append(l)
def frames(ip):
    c = chain.get(ip.lstrip("0"), []); return [(c[i], re.sub(r" \(discriminator.*", "", c[i + 1]).split("/include/")[-1].split("/src/")[-1]) for i in range(0, len(c) - 1, 2)]
def short(f):
    f = re.sub(r"\(anonymous namespace\)", "anon", f).split("(")[0]
    while re.search(r"<[^<>]*>", f): f = re.sub(r"<[^<>]*>", "", f)
    return f[-90:]
def table(title, g, key, top=45):
    names = sorted(S[g]); T = {s: collections.Counter() for s in names}
    for s in names:
        for ip, n in S[g][s].items(): T[s][key(ip)] += n
    tot = {s: sum(T[s].values()) for s in names}; base = tot["t-now"]
    print(f"== {g}: {title}; samples {tot}"); print("   % of t-now's samples:", *names)
    for k in sorted(set().union(*T.values()), key=lambda k: -abs(T["t-gb"][k] - T["t-now"][k]))[:top]: print("  ", *(f"{100 * T[s][k] / base:7.2f}" for s in names), f"{100 * (T['t-gb'][k] - T['t-now'][k]) / base:+6.2f}", k)
for g in S:
    table("by function", g, lambda ip: "kernel: " + sym[ip][:60] if ip.startswith("ffff") else short((frames(ip) or [(sym[ip], "")])[-1][0]), 40)
    def nig(ip):   # the innermost place in the search's own code
        if ip.startswith("ffff"): return "kernel: " + sym[ip][:60]
        fr = frames(ip); own = [x for x in fr if "nigiri" in x[1] or "motis" in x[1]]; x = (own or fr or [("?", "?")])[0]; return f"{x[1]}  <- {fr[0][1] if fr else ''}"
    if any(ip in chain and "nigiri" in str(frames(ip)) and ":?" not in str(frames(ip)[0]) for ip in user): table("by line of the search", g, nig, 70)
    # (a release build has no line numbers of ours: the 64-byte pieces of code that cost more, disassembled)
    piece = lambda ip: ip if ip.startswith("ffff") else f"{int(ip, 16) & ~63:x}"
    table("by piece of code", g, lambda ip: piece(ip) if ip.startswith("ffff") else f"{piece(ip)} {short((frames(ip) or [(sym[ip], '')])[-1][0])}", 40)
    D = collections.Counter()
    for ip in user: D[piece(ip)] += S[g]["t-gb"][ip] - S[g]["t-now"][ip]
    for b, n in D.most_common(16):
        a = int(b, 16); print(f"-- {g} {b}: {n} samples more with Great Britain")
        for l in subprocess.run(["objdump", "-d", "--no-show-raw-insn", "-C", f"--start-address={a - 32}", f"--stop-address={a + 96}", binary], capture_output=True, text=True).stdout.splitlines()[7:]:
            ip = l.strip().split(":")[0]; print(f"   {S[g]['t-now'][ip]:6} {S[g]['t-gb'][ip]:6} {l[:130]}")
json.dump({g: {s: c.most_common(4000) for s, c in v.items()} for g, v in S.items()}, open(out + "/ips.json", "w"))
