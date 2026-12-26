import importlib.util,sys,zipfile,collections as C,os,time
sp=importlib.util.spec_from_file_location("p",sys.argv[1]); p=importlib.util.module_from_spec(sp); sp.loader.exec_module(p)
for f in sys.argv[2:]:
    try:
        t=time.time(); z=zipfile.ZipFile(f); c=p.train_codes(z,set(z.namelist()))
        if c or time.time()-t>8:
            n=C.Counter(r["trip_headsign"].strip() for r in p.read_rows(z,"trips.txt") if r["trip_id"] in c); print(os.path.basename(f),len(c),n.most_common(5),f"{time.time()-t:.0f} s",flush=True)
    except Exception as e: print("ERR",f,repr(e))
print(len(sys.argv)-2,"files")
