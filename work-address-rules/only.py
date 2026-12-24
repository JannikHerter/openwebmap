# only.py <dump.jsonl.zst> <changed.tsv> <why> <out.jsonl.zst>: the rows of the objects whose address was hidden
import sys,json,subprocess
ids={l.split('\t')[0].upper() for l in open(sys.argv[2]) if l.split('\t')[1]==sys.argv[3]}
out=subprocess.Popen(["zstd","-q","-f","-o",sys.argv[4]],stdin=subprocess.PIPE); n=0
for l in subprocess.Popen(["zstd","-dc",sys.argv[1]],stdout=subprocess.PIPE).stdout:
    if b'"type":"Place"' not in l[:40]: continue
    c=json.loads(l)["content"]; c=c if isinstance(c,list) else [c]
    if any(f'{r.get("object_type")}{r.get("object_id")}' in ids for r in c): out.stdin.write(l); n+=1
out.stdin.close(); out.wait(); print(sys.argv[3],len(ids),n)
