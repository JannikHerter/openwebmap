import json,sys,statistics as st
D=sys.argv[1]; G=json.load(open(D+"/work.json")); A=json.load(open(D+"/answers.json"))
f=lambda p: 49.9<p["lat"]<59 and -5.4<p["lon"]<1.8 and not (p["lat"]<51.1 and p["lon"]>1.45)
def kind(k):
    if k.startswith("later"): return "later pages"
    a=A.get(f"gb-x {k}") or {}; return "?" if "from" not in a else "end in Britain" if f(a["from"]) or f(a["to"]) else "no end in Britain"
c=lambda k,n: st.median(G[k][n]["cpu"]); q=lambda x,p: sorted(x)[int(p*len(x))]
for t in ("no end in Britain","end in Britain","later pages","?","ALL"):
    ks=[k for k in G if t in ("ALL",kind(k))]
    if ks: print(f"{t:18}{len(ks):4}", " ".join(f"{n} {sum(c(k,n) for k in ks)/sum(c(k,'now-x') for k in ks):.3f} ({q([c(k,n) for k in ks],.5):.0f}/{q([c(k,n) for k in ks],.95):.0f})" for n in ("now-x","gb-x","gb-0","gb-0m30","gb-0m60")))
