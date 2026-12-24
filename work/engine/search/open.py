"""Moonshot 11's open questions, asked of the server and of a pack: open.py PACK_TOOL PACK|URL COUNTRIES [SERVER]
Reads only questions-open.ndjson, never the secret half. Prints both engines' rates and every question that only one
of them answers. The check is Moonshot 11's (distance limit, name) without the parts that need its drawing files."""
import collections, json, os, re, subprocess, sys, urllib.parse, urllib.request
M = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
T = M + '/work/truth/search'
sys.path.insert(0, T + '/bin')
from score import same, hn, dist  # functions only, reads no file
tool, pack, countries = sys.argv[1:4]
server = sys.argv[4] if len(sys.argv) > 4 else 'http://127.0.0.1:2322'
Q = [q for q in map(json.loads, open(T + '/questions-open.ndjson')) if 'id' in q and q['place']['country'] in countries.split(',')]

for q in Q:  # (an address with a typo and one without are two groups)
    if q['features'].get('typo') in (True, 'True'): q['features']['kind'] += ' typo'
if os.environ.get('TYPING'):  # their beginnings too, as Moonshot 11 does: 3, 5, 8, 12 letters, near the place
    def begun(q, n):
        t = q['truth']['value']; at = q['question'].get('near') or [t['lon'] + .03, t['lat'] - .02]
        return q | {'id': f"{q['id']}-{n}", 'question': q['question'] | {'q': q['question']['q'][:n].rstrip(), 'near': at}, 'features': q['features'] | {'typing': n}}
    Q += [begun(q, n) for q in Q for n in (3, 5, 8, 12) if len(q['question']['q']) > n + 2]
def right(q, f):
    t, k = q['truth']['value'], q['features']
    d = dist((t['lon'], t['lat']), (f['lon'], f['lat']))
    e = f.get('extent')
    if e and not k['kind'].startswith('address') and e[0] <= t['lon'] <= e[2] and min(e[1], e[3]) <= t['lat'] <= max(e[1], e[3]): d = 0
    if d > k['limit_m']: return False
    if k['kind'].startswith('address') and 'typing' not in k:
        want = [hn(x) for x in re.findall(r'\d+\s?[a-zA-Z]?\b', t['name'])]
        return bool(f.get('housenumber')) and (d < 40 or hn(f['housenumber']) in want)
    return same(t['name'], '', [f.get('name') or '']) >= .4

def asked(q):
    near = q['question'].get('near')
    return {'q': q['question']['q'], 'limit': 5} | ({'lon': near[0], 'lat': near[1], 'zoom': 14} if near else {})

def of_server(q, server=server):
    r = json.load(urllib.request.urlopen(server + '/api?' + urllib.parse.urlencode(asked(q)), timeout=30))
    return [f['properties'] | dict(zip(('lon', 'lat'), f['geometry']['coordinates'])) for f in r['features']]

lines = '\n'.join(json.dumps(asked(q) | {'id': q['id']}) for q in Q)
if pack.startswith('http'):  # another server instead of a pack
    packed = {q['id']: of_server(q, pack) for q in Q}
else:
    out = subprocess.run([tool, 'answer', '--pack', pack], input=lines, capture_output=True, text=True, check=True).stdout
    packed = {a['id']: a.get('results', []) for a in map(json.loads, out.splitlines())}
rate, agree = collections.defaultdict(lambda: [0] * 5), 0
for q in Q:
    a, b = ([right(q, f) for f in r] for r in (of_server(q), packed[q['id']]))
    agree += (a[:1] == [True]) == (q['verdict']['today'] == 'ok')
    t = q['features'].get('typing')
    for k in (f'typing {t}', 'all typing') if t else (q['features']['kind'], 'all whole'):
        for i, v in enumerate((True, a[:1] == [True], any(a), b[:1] == [True], any(b))): rate[k][i] += v
    if any(a) != any(b) or (a[:1] == [True]) != (b[:1] == [True]):
        rank = lambda r: r.index(True) + 1 if any(r) else '-'
        first = packed[q['id']][:1]
        print(f"{q['id']} {asked(q)['q']!r}: server {rank(a)}, pack {rank(b)}", *(f"(pack's first: {f.get('name') or f.get('street')}, {f.get('city')})" for f in first))
print(f"my check of the server's first answer agrees with Moonshot 11's verdict in {agree} of {len(Q)}")
for k, (n, *v) in rate.items(): print(f"{k:<12} n {n:>3}  first/first five %: server {100*v[0]/n:.0f}/{100*v[1]/n:.0f}  pack {100*v[2]/n:.0f}/{100*v[3]/n:.0f}")
