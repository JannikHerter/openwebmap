"""Any questions, asked of the server and of a pack: both.py TOOL PACK[,LIMITS…] "q" | "q @lat,lon,zoom" …   (SERVER=url, default :2322)"""
import json, os, subprocess, sys, urllib.parse, urllib.request
tool, pack, *limits = [sys.argv[1], *sys.argv[2].split(',')]
server = os.environ.get('SERVER', 'http://127.0.0.1:2322')
def show(f): return f"{f.get('name') or f.get('street')} {f.get('housenumber') or ''} [{f.get('osm_value')}] {f.get('city') or ''}"
for text in sys.argv[3:]:
    q, _, at = text.partition(' @'); a = {'q': q, 'limit': 5}
    if at: a |= dict(zip(('lat', 'lon', 'zoom'), map(float, at.split(',')))); a['zoom'] = int(a['zoom'])
    r = json.load(urllib.request.urlopen(server + '/api?' + urllib.parse.urlencode(a), timeout=30))['features']
    out = subprocess.run([tool, 'answer', '--pack', pack, *limits], input=json.dumps(a | {'id': 1}), capture_output=True, text=True, check=True).stdout
    print('==', text); print('  server', ' | '.join(show(f['properties']) for f in r)); print('  pack  ', ' | '.join(show(f) for f in json.loads(out).get('results', [])))
