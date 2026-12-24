import sys
p=sys.argv[1]; s=open(p).read()
a='''  if (r.is_rt()) {
    rt_transport_is_cancelled_.set(to_idx(r.rt_), true);
  }
'''
assert s.count(a)==1
s=s.replace(a,'''  if (r.is_rt()) {
    rt_transport_is_cancelled_.set(to_idx(r.rt_), true);
    // The search doesn't look at the flag, only at where one can get on and
    // off: as with a train that skips all its stops.
    for (auto& s : rt_transport_location_seq_[r.rt_]) {
      s = stop{stop{s}.location_idx(), false, false, false, false}.value();
    }
  }
''')
open(p,'w').write(s)
