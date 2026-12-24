s=open("tools/cold.cc").read()
s=s.replace('struct Use {','''void graph_pages(int k) { // the graph's pages in memory
  std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b);
    std::vector<unsigned char> in((b - a) / 4096); mincore((void*)a, b - a, in.data()); std::ofstream f(std::string(getenv("OWM_GRAPH")) + std::to_string(k)); for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) f << p << "\\n"; } }
struct Use {''',1)
s=s.replace("auto res2","if (getenv(\"OWM_GRAPH\")) { static int k = 0; graph_pages(k++); } auto res2",1)
open("tools/cold.cc","w").write(s)
