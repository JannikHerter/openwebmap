import json,sys,statistics as st
D=sys.argv[1]; R=[json.load(open(f"{D}/latency-{i}/answers.json")) for i in (1,2,3)]
keys=[k[6:] for k in R[0] if k.startswith("now-x ")]; q=lambda x,p: sorted(x)[min(len(x)-1,int(p*len(x)))]
f=lambda p: 49.9<p["lat"]<59 and -5.4<p["lon"]<1.8 and not (p["lat"]<51.1 and p["lon"]>1.45)
def gb(k): a=R[0][f"gb-best {k}"][3]; return "from" in a and (f(a["from"]) or f(a["to"]))
G={k for k in keys if gb(k)}; print("ends in Britain:",sorted(G))
T=lambda r,n,k: r[f"{n} {k}"][0]*1000
sets=[("all without Britain's ends",lambda k:k not in G),("usual: city",lambda k:k.startswith("city")),("mid",lambda k:k.startswith("mid")),("long",lambda k:k.startswith("long")),("slow+slowback",lambda k:k.startswith("slow")),("belong",lambda k:k.startswith("belong")),("becoach w/o Britain",lambda k:k.startswith("becoach") and k not in G),("beinlong",lambda k:k.startswith("beinlong")),("becity",lambda k:k.startswith("becity")),("beinmid+bemid",lambda k:k.startswith(("beinmid","bemid")))]
for t,g in sets:
    ks=[k for k in keys if g(k)]
    print(f"{t:27}{len(ks):4}"," | ".join(f"{n} p50 "+"/".join(f"{q([T(r,n,k) for k in ks],.5):.0f}" for r in R)+" p95 "+"/".join(f"{q([T(r,n,k) for k in ks],.95):.0f}" for r in R) for n in ("now-x","now-ctl","gb-best","now-best")))
m=lambda n,k: st.median(T(r,n,k) for r in R); print("most extra time, median of 3 runners:")
for d,k in sorted(((m("gb-best",k)-(m("now-x",k)+m("now-ctl",k))/2,k) for k in keys if k not in G),reverse=True)[:22]:
    a=R[0][f"gb-best {k}"][3]; print(f"  {k:12} {m('now-x',k):5.0f} {m('now-ctl',k):5.0f} -> {m('gb-best',k):5.0f} (switches without GB {m('now-best',k):5.0f})",[round(a[x][y],1) for x in ("from","to") for y in ("lat","lon")],"trips",len(a["itineraries"]))
