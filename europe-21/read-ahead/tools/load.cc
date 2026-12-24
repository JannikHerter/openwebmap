// load <valhalla.json> <kind, action, request> <reads file> <part> <parts>: starts with nothing in memory, then all of them
//   cpu ms (whole process)  major faults  warm ms  route | reads per file
#include "baldr/rapidjson_utils.h"
#include "tyr/actor.h"
#include "worker.h"
#include "midgard/logging.h"
#include <boost/property_tree/ptree.hpp>
#include <chrono>
#include <fcntl.h>
#include <fstream>
#include <iostream>
#include <sstream>
#include <sys/mman.h>
#include <sys/resource.h>
#include <unistd.h>
std::string reads_file;
std::string reads() { std::ifstream f(reads_file); std::string l; std::getline(f, l); return l; }
void forget() {
  std::ifstream maps("/proc/self/maps"); std::string l; std::vector<std::string> names;
  while (std::getline(maps, l)) if (l.find(".bounds") != std::string::npos || l.find("_tiles.tar") != std::string::npos) {
    unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b); madvise((void*)a, b - a, MADV_DONTNEED); names.push_back(l.substr(l.find('/'))); }
  for (auto& n : names) { int f = open(n.c_str(), O_RDONLY); posix_fadvise(f, 0, 0, POSIX_FADV_DONTNEED); close(f); }
}
std::string tables() { // the bounds' pages in memory, per table
  std::ifstream maps("/proc/self/maps"); std::string l, out;
  while (std::getline(maps, l)) if (l.find(".bounds") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b);
    std::vector<unsigned char> in((b - a) / 4096); mincore((void*)a, b - a, in.data()); const uint64_t* h = (const uint64_t*)a;
    uint64_t at[5] = {0, 64 + h[1] * 48, 0, 0, 0}; at[2] = at[1] + h[2] * 4; at[3] = at[2] + (h[4] + 1) * 4; at[4] = at[3] + h[5] * 12; long n[5] = {};
    for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) { int t = 4; while (at[t] > p * 4096) --t; ++n[t]; }
    if (getenv("OWM_PAGES")) { static int k = 0; std::ofstream f(std::string(getenv("OWM_PAGES")) + std::to_string(k++)); for (int t = 1; t < 5; ++t) f << at[t] / 4096 << " "; f << "\n"; for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) f << p << "\n"; }
    out += " nodes " + std::to_string(n[1]) + " first " + std::to_string(n[2]) + " arcs " + std::to_string(n[3]) + " turns " + std::to_string(n[4]); }
  return out; }
void graph_pages(int k) { // the graph's pages in memory
  std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b);
    std::vector<unsigned char> in((b - a) / 4096); mincore((void*)a, b - a, in.data()); std::ofstream f(std::string(getenv("OWM_GRAPH")) + std::to_string(k)); for (size_t p = 0; p < in.size(); ++p) if (in[p] & 1) f << p << "\n"; } }
struct Use { double cpu; long faults; };
int main(int c, char** a) {
  valhalla::midgard::logging::Configure({{"type", ""}}); reads_file = a[3];
  boost::property_tree::ptree conf; rapidjson::read_json(a[1], conf); valhalla::tyr::actor_t act(conf, true);
  if (getenv("OWM_RANDOM")) { std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b); madvise((void*)a, b - a, MADV_RANDOM); } }
  std::ifstream in(a[2]); std::string l; int i = 0, step = atoi(a[4]); uint64_t sum = 0; std::vector<double> times; bool first = true; auto start = std::chrono::steady_clock::now();
  while (std::getline(in, l)) { if (i++ % step) continue; auto t1 = l.find('\t'), t2 = l.find('\t', t1 + 1); std::string kind = l.substr(0, t1), what = l.substr(t1 + 1, t2 - t1 - 1), js = l.substr(t2 + 1), res;
    if (first) { try { act.route(js); } catch (...) {} forget(); reads(); first = false; }
    auto t = std::chrono::steady_clock::now();
    try { res = what == "route" ? act.route(js) : what == "trace_attributes" ? act.trace_attributes(js) : what == "trace_route" ? act.trace_route(js) : what == "isochrone" ? act.isochrone(js) : what == "sources_to_targets" ? act.matrix(js) : what == "locate" ? act.locate(js) : throw std::runtime_error("what is " + what); }
    catch (const std::exception& e) { res = std::string("ERR ") + e.what(); }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
    printf("%s\t%.0f\t%zu\t%s\n", kind.c_str(), ms, std::hash<std::string>()(res), getenv("OWM_EACH") ? reads().c_str() : ""); if (res.substr(0, 3) == "ERR") fprintf(stderr, "%s\n", res.c_str()); }
  printf("all\t%.0f\t%s |%s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count(), reads().c_str(), tables().c_str());
}
