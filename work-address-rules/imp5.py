import json,sys
def read(f):
    o={}
    for l in open(f):
        j=json.loads(l)
        if j['type']!='Place': continue
        c=j['content']; c=c if isinstance(c,list) else [c]
        for r in c:
            if 'object_id' in r and r.get('country_code')=='lu': o[(r['object_type'],r['object_id'],r.get('housenumber'))]=(r['importance'],(r.get('name') or {}).get('name'),r['osm_key']+'='+r['osm_value'])
    return o
a,b=read('dumps/lu.jsonl'),read('imp/lu.jsonl')
assert len(a)==len(b)
ta=sorted(a,key=lambda k:-a[k][0]);tb=sorted(b,key=lambda k:-b[k][0])
for x,y in list(zip(ta,tb))[:40]: print(f"{a[x][0]:.3f} {a[x][1][:26]:26} {a[x][2]:26} | {b[y][0]:.3f} {str(b[y][1])[:30]:30} {b[y][2]}")
ra={k:n for n,k in enumerate(ta)}; rb={k:n for n,k in enumerate(tb)}
print('\nup'); 
for k in sorted(tb[:400],key=lambda k:rb[k]-ra[k])[:12]: print(ra[k],rb[k],b[k])
print('down')
for k in sorted(ta[:400],key=lambda k:ra[k]-rb[k])[:14]: print(ra[k],rb[k],a[k],b[k][0])
