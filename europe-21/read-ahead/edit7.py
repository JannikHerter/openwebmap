s=open("tools/cold.cc").read()
i=s.index("  auto run = [&]")
s=s[:i].replace("cold <valhalla.json> <requests.tsv> <reads file> [warm]: each request with nothing of the graph and the bounds in memory","load <valhalla.json> <kind, action, request> <reads file> <part> <parts>: starts with nothing in memory, then all of them").split("struct Use {")[0].replace("// name  ms","// ")+'''struct Use { double cpu; long faults; };
int main(int c, char** a) {
  valhalla::midgard::logging::Configure({{"type", ""}}); reads_file = a[3];
  boost::property_tree::ptree conf; rapidjson::read_json(a[1], conf); valhalla::tyr::actor_t act(conf, true);
  if (getenv("OWM_RANDOM")) { std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b); madvise((void*)a, b - a, MADV_RANDOM); } }
  std::ifstream in(a[2]); std::string l; int i = 0, step = atoi(a[4]); uint64_t sum = 0; std::vector<double> times; bool first = true; auto start = std::chrono::steady_clock::now();
  while (std::getline(in, l)) { if (i++ % step) continue; auto t1 = l.find('\\t'), t2 = l.find('\\t', t1 + 1); std::string kind = l.substr(0, t1), what = l.substr(t1 + 1, t2 - t1 - 1), js = l.substr(t2 + 1), res;
    if (first) { try { act.route(js); } catch (...) {} forget(); reads(); first = false; }
    auto t = std::chrono::steady_clock::now();
    try { res = what == "route" ? act.route(js) : what == "trace_attributes" ? act.trace_attributes(js) : what == "trace_route" ? act.trace_route(js) : what == "isochrone" ? act.isochrone(js) : what == "sources_to_targets" ? act.matrix(js) : what == "locate" ? act.locate(js) : throw std::runtime_error("what is " + what); }
    catch (const std::exception& e) { res = std::string("ERR ") + e.what(); }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
    printf("%s\\t%.0f\\t%zu\\n", kind.c_str(), ms, std::hash<std::string>()(res)); if (res.substr(0, 3) == "ERR") fprintf(stderr, "%s\\n", res.c_str()); }
  printf("all\\t%.0f\\t%s |%s\\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count(), reads().c_str(), tables().c_str());
}
'''
open("tools/load.cc","w").write(s)
