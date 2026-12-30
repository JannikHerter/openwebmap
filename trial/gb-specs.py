import json,re
def tfl(p,name):
    j=json.load(open(p)); 
    for r in j["timetable"]["routes"]:
        for s in r["schedules"]:
            if s["name"]==name: return sorted({f"{int(x['hour'])%24:02d}:{int(x['minute']):02d}" for x in s["knownJourneys"]} ) if 0 else [f"{int(x['hour'])%24:02d}:{int(x['minute']):02d}" for x in s["knownJourneys"]]
L=[]
for d,n in (("2027-01-13","Monday to Thursday"),("2027-01-15","Friday"),("2027-01-16","Saturday"),("2027-01-17","Sunday")): L.append(dict(dep=True,name="TfL bus 24 from Grosvenor Road, "+n,lines=["24"],date=d,at={"490011003E":tfl("t24.json",n)}))
L.append(dict(dep=True,name="TfL bus 24 on 1 January",lines=["24"],date="2027-01-01",at={"490011003E":None}))
for d in ("2027-01-13","2027-01-16"): L.append(dict(dep=True,name="Victoria line from Brixton",lines=["Victoria","Victoria line"],date=d,at={"brixton":tfl("tvic.json","Daily")}))
L.append(dict(dep=True,name="DLR from Bank",lines=["DLR","Docklands Light Railway"],date="2027-01-13",at={"^bank":tfl("tdlr.json","Monday - Friday")}))
json.dump(L,open("london.json","w"))
S,sec=dict(),None; dirs=0; at={}
for l in open("loth44.txt"):
    if re.match(r"\s*44 .* to ",l): d=l.split()[1]
    if m:=re.match(r"\s*(Mondays to Fridays|Saturdays|Sundays)",l): sec=m[1]
    for st in ("Balerno Cockburn Cres","Wallyford Fa’side Ave"):
        if l.strip().startswith(st) and ((st[0]=="B")==(d=="Balerno")):
            at.setdefault((sec,st),[]).extend(f"{a}:{b}" for a,b in re.findall(r"(?<!\S)([012]\d)([0-5]\d)(?!\S)",l))
rx={"B":"cockburn cres","W":"fa.?side ave"}
json.dump([dict(dep=True,name=f"Lothian 44 {k[1]} {k[0]} (the 'every N minutes' gap shows as not published)",lines=["44"],agency="lothian",date={"M":"2027-01-13","S":"2027-01-16"}[k[0][0]] if k[0]!="Sundays" else "2027-01-17",at={rx[k[1][0]]:v}) for k,v in at.items()]+[dict(dep=True,name="Lothian 44 on 1 January",lines=["44"],agency="lothian",date="2027-01-01",at={"cockburn cres":None})]+[dict(name="Edinburgh Trams",lines=["T50","Tram","T1","1"],agency="tram",date=d,at={"edinburgh airport":None,"newhaven":None}) for d in ("2027-01-13","2027-01-01")],open("edin.json","w"))
