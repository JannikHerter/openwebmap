s=open("tools/cold.cc").read()
s=s.replace('struct Use {','''std::string tables() { // the bounds' pages in memory, per table
  std::ifstream maps("/proc/self/maps"); std::string l, out;
  while (std::getline(maps, l)) if (l.find(".bounds") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b);
    std::vector<unsigned char> in((b - a) / 4096); mincore((void*)a, b - a, in.data()); const uint64_t* h = (const uint64_t*)a;
    uint64_t at[5] = {0, 64 + h[1] * 48, 0, 0, 0}; at[2] = at[1] + h[2] * 4; at[3] = at[2] + (h[4] + 1) * 4; at[4] = at[3] + h[5] * 12; long n[5] = {};
    for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) { int t = 4; while (at[t] > p * 4096) --t; ++n[t]; }
    out += " nodes " + std::to_string(n[1]) + " first " + std::to_string(n[2]) + " arcs " + std::to_string(n[3]) + " turns " + std::to_string(n[4]); }
  return out; }
struct Use {''',1)
s=s.replace("auto r = reads(); auto res2","auto r = reads() + \" |\" + tables(); auto res2",1)
open("tools/cold.cc","w").write(s)
