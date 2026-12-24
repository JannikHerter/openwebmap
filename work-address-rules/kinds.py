import sys, json, collections
c=collections.defaultdict(collections.Counter)
for l in sys.stdin:
    d=json.loads(l)
    if d.get('type')!='Place': continue
    for p in d['content']:
        a=p.get('address') or {}
        t=p.get('address_type') or '-'
        k=p.get('osm_key')
        num='nr' if p.get('housenumber') else '-'
        b=c[(t,k if t in('house','other') else '*',num)]
        b['all']+=1
        for f in ('street','suburb','city','postcode'):
            if f=='postcode':
                b[f]+= 'postcode' in p
            else: b[f]+= f in a
for k,b in sorted(c.items(),key=lambda x:-x[1]['all'])[:45]:
    print(k,b['all'],*(f"{f} {100*b[f]/b['all']:.0f}" for f in ('street','suburb','city','postcode')))
