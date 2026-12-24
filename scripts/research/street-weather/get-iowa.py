"""Iowa's road stations and the forecast known a day earlier, winter 2025/26 -> ia-obs.csv, ia-fc.json"""
import sys, csv, io, json, time, urllib.request, collections as C, os
S = sys.argv[1]   # state, and every how manieth station
def get(u):
    for n in range(4):
        try: return urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'road-weather-research/1.0'}), timeout=170).read().decode()
        except Exception as e: print(e, flush=True); time.sleep(20*(n+1))
rows = list(csv.DictReader(open(S+'-3d.csv'))); c = C.Counter(r['station'] for r in rows if r['tfs0_text'] not in ('', 'NA', 'Other')); st = sorted(k for k, v in c.items() if v > 50)[::int(sys.argv[2])][:20]
geo = {f['id']: f['geometry']['coordinates'] for f in json.load(open(S+'.geojson'))['features']}; print(len(st), 'stations', flush=True)
M = [('2025-11-01', '2025-12-01'), ('2025-12-01', '2026-01-01'), ('2026-01-01', '2026-02-01'), ('2026-02-01', '2026-03-01'), ('2026-03-01', '2026-04-01')]
if not os.path.exists(S.lower()+'-obs.csv'):
    with open(S.lower()+'-obs.part', 'w') as o:
        w = csv.writer(o); w.writerow(['station', 'hour', 'tmpf', 'dwpf', 'sknt', 'tfs0', 'state', 'pcpn'])
        for a, b in M:
            t = get(f'https://mesonet.agron.iastate.edu/cgi-bin/request/rwis.py?sts={a}T00:00Z&ets={b}T00:00Z&stations={",".join(st)}&what=txt&vars=tmpf,dwpf,sknt,tfs0,tfs0_text,pcpn&tz=UTC'); best = {}
            for r in csv.DictReader(io.StringIO(t)):
                m = int(r['obtime'][14:16]); 
                if m < 12 and r['tfs0']: best.setdefault((r['station'], r['obtime'][:13]), r)   # the first value after the full hour
            for (s, h), r in sorted(best.items()): w.writerow([s, h, r['tmpf'], r['dwpf'], r['sknt'], r['tfs0'], r['tfs0_text'], r['pcpn']])
            print(a, len(t)//1000, 'kB', len(best), 'hours', flush=True)
    os.rename(S.lower()+'-obs.part', S.lower()+'-obs.csv')
V = 'temperature_2m,dew_point_2m,precipitation,snowfall,wind_speed_10m,shortwave_radiation,direct_radiation,cloud_cover'
fc = {}
for i in range(0, len(st), 5):
    q = st[i:i+5]; t = get('https://previous-runs-api.open-meteo.com/v1/forecast?latitude=' + ','.join(str(geo[s][1]) for s in q) + '&longitude=' + ','.join(str(geo[s][0]) for s in q) + '&start_date=2025-11-01&end_date=2026-03-31&models=gfs_hrrr&wind_speed_unit=ms&hourly=' + ','.join(v+'_previous_day1' for v in V.split(',')))
    d = json.loads(t); d = d if isinstance(d, list) else [d]
    for s, x in zip(q, d): fc[s] = {'elev': x['elevation'], **{k.replace('_previous_day1', ''): v for k, v in x['hourly'].items()}}
    print('forecast', i, sum(v is None for v in d[0]['hourly']['temperature_2m_previous_day1']), 'missing of', len(d[0]['hourly']['time']), flush=True); time.sleep(5)
json.dump(fc, open(S.lower()+'-fc.json', 'w')); print('done')
