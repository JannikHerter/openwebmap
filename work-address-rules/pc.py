import json,sys,subprocess,collections,math
d={}
for l in sys.stdin:
    if '"osm_value":"postcode"' in l:
        c=json.loads(l)['content']; c=c[0] if isinstance(c,list) else c
        if c.get('country_code')=='lu': d[c['name']['name']]=c['centroid']
reg=collections.defaultdict(list)
for l in open(sys.argv[1]):
    f=l.rstrip('\n').split('\t'); reg[f[6].replace(' ','')].append((float(f[0]),float(f[1])))
norm={k.replace('L-','').strip():v for k,v in d.items()}
print(len(d),'dump',len(reg),'register', 'both',len(set(norm)&set(reg)),'only dump',sorted(set(norm)-set(reg))[:12],'only register',len(set(reg)-set(norm)))
print(sorted(d)[:5])
