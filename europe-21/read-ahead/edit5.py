s=open("tools/cold.cc").read()
s=s.replace('  auto run = [&]','''  if (getenv("OWM_RANDOM")) { std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b); madvise((void*)a, b - a, MADV_RANDOM); } }
  auto run = [&]''',1)
open("tools/cold.cc","w").write(s)
