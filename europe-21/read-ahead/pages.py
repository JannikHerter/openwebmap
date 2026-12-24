# pages.py drop|show <road.bounds>: which part of the arcs is in memory, by position in the file (mincore, 4 KB pages)
import ctypes,mmap,os,struct,sys
p=sys.argv[2]; fd=os.open(p,os.O_RDONLY); size=os.fstat(fd).st_size
if sys.argv[1]=="drop": os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED); sys.exit()
_,t,n,e,v,a,_,_=struct.unpack("<8Q",os.pread(fd,64,0))
c=ctypes.CDLL(None,use_errno=True); c.mmap.restype=ctypes.c_void_p; c.mmap.argtypes=[ctypes.c_void_p,ctypes.c_size_t,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_long]
c.mincore.argtypes=[ctypes.c_void_p,ctypes.c_size_t,ctypes.c_char_p]
m=c.mmap(None,size,1,1,fd,0); vec=ctypes.create_string_buffer(size//4096+1); assert c.mincore(m,size,vec)==0; r=[b&1 for b in vec.raw]
f=64+t*48+n*4; parts={"node->vertex":(64+t*48,f),"first_arc":(f,f+(v+1)*4),"arcs":(f+(v+1)*4,f+(v+1)*4+a*12),"turns":(f+(v+1)*4+a*12,size)}
for k,(s,z) in parts.items():
    q=r[s//4096:z//4096]; N=20; print(f"{k:13}{(z-s)/1e6:7.0f} MB, in memory {sum(q)*4096/1e6:6.1f} MB; per 5 % of it, MB:",*[f"{sum(q[i*len(q)//N:(i+1)*len(q)//N])*4096/1e6:.1f}" for i in range(N)])
