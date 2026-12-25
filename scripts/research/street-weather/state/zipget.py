"""Members of a zip on a server that answers range requests, one request per member, one after the other, a second apart:
zipget.py <url> <regex> <folder>"""
import io, os, re, sys, time, zipfile, zlib, urllib.request
url, want, out = sys.argv[1:4]
def part(a, b):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'Range': f'bytes={a}-{b}'}), timeout=60) as r: return r.read()
with urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=20) as r: url, size = r.url, int(r.headers['Content-Length'])
class Tail(io.BytesIO):  # the end of the file has the list of members
    def __init__(s, d): super().__init__(d); s.off = size - len(d)
    def seek(s, o, w=0): return super().seek(max(0, o - s.off) if w == 0 else o, w) + s.off
    def tell(s): return super().tell() + s.off
z = zipfile.ZipFile(Tail(part(max(0, size - (1 << 20)), size - 1)))
l = [i for i in z.infolist() if re.search(want, i.filename) and not i.is_dir()]
print(len(z.infolist()), 'members,', len(l), 'wanted, e.g.', [i.filename for i in (l or z.infolist())[:3]], flush=True)
for i in l:
    f = f'{out}/{os.path.basename(i.filename)}'
    if os.path.exists(f): continue
    time.sleep(1); d = part(i.header_offset, i.header_offset + 30 + 1000 + i.compress_size)
    n = 30 + int.from_bytes(d[26:28], 'little') + int.from_bytes(d[28:30], 'little'); d = d[n:n + i.compress_size]
    d = zlib.decompress(d, -15) if i.compress_type == 8 else d
    assert zlib.crc32(d) == i.CRC, f
    open(f + '.part', 'wb').write(d); os.rename(f + '.part', f)
print('done')
