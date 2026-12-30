import json,sys,statistics as st
D=sys.argv[1]; G=json.load(open(D+"/work.json")); A=json.load(open(D+"/answers.json")); c=lambda k,n: st.median(G[k][n]["cpu"]); v=lambda k,n: G[k][n]["stats"].get("n_routes_visited",0)
strip=lambda a: [(i["startTime"],i["endTime"],i["transfers"]) for i in a.get("itineraries",[])]
ends=lambda a: (a["from"]["lat"],a["from"]["lon"],a["to"]["lat"],a["to"]["lon"])
ingb=lambda la,lo: 49.9<la<59 and -6.5<lo<1.8 and not (la<51.1 and lo>1.45)
rows=[]
for k in G:
    a,b=A.get(f"now-x {k}") or {},A.get(f"gb-x {k}") or {}
    if "from" not in b: continue
    e=ends(b); rows.append((c(k,"gb-x")-c(k,"now-x"),k,c(k,"now-x"),c(k,"gb-x"),c(k,"gb-0"),v(k,"now-x")/1e3,v(k,"gb-x")/1e3,strip(a)==strip(b),ingb(*e[:2]) or ingb(*e[2:]),[round(x,1) for x in e]))
rows.sort(reverse=True)
print("coach questions"); 
for r in [r for r in rows if r[1].startswith("coach")]: print("  %-9s +%4.0f ms: %5.0f -> %5.0f (0 %%: %5.0f) visits %5.0fk -> %5.0fk same trips %s, end in Britain %s %s"%(r[1],r[0],*r[2:7],*r[7:]))
print("dearest others"); 
for r in [r for r in rows if not r[1].startswith("coach")][:12]: print("  %-9s +%4.0f ms: %5.0f -> %5.0f (0 %%: %5.0f) visits %5.0fk -> %5.0fk same trips %s, end in Britain %s %s"%(r[1],r[0],*r[2:7],*r[7:]))
for t,f in (("with an end in Britain",lambda r:r[8]),("without",lambda r:not r[8])):
    q=[r for r in rows if f(r)]; n=sum(r[2] for r in q)
    if q: print(t,len(q),"questions, gb-x",round(sum(r[3] for r in q)/n,3),"gb-0",round(sum(r[4] for r in q)/n,3),"of now-x; other trips:",sum(not r[7] for r in q))
