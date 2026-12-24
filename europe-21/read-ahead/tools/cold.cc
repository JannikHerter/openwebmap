// cold <valhalla.json> <requests.tsv> <reads file> [warm]: each request with nothing of the graph and the bounds in memory
// name  ms  cpu ms (whole process)  major faults  warm ms  route | reads per file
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
Use use() { rusage r; getrusage(RUSAGE_SELF, &r); return {(r.ru_utime.tv_sec + r.ru_stime.tv_sec) * 1e3 + (r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1e3, r.ru_majflt}; }
int main(int c, char** a) {
  valhalla::midgard::logging::Configure({{"type", ""}}); reads_file = a[3];
  boost::property_tree::ptree conf; rapidjson::read_json(a[1], conf); valhalla::tyr::actor_t act(conf, true);
  if (getenv("OWM_RANDOM")) { std::ifstream maps("/proc/self/maps"); std::string l; while (std::getline(maps, l)) if (l.find("_tiles.tar") != std::string::npos) { unsigned long a, b; sscanf(l.c_str(), "%lx-%lx", &a, &b); madvise((void*)a, b - a, MADV_RANDOM); } }
  auto run = [&](const std::string& js, double& ms) { auto t = std::chrono::steady_clock::now(); std::string res; valhalla::Api api;
    try { act.route(js, nullptr, &api); char b[200]; for (int i = 0; i < api.trip().routes_size(); ++i) { double cost = 0, sec = 0; for (auto& leg : api.trip().routes(i).legs()) { auto& n = leg.node(leg.node_size() - 1).cost().elapsed_cost(); cost += n.cost(); sec += n.seconds(); } snprintf(b, 200, "%s%.1f/%.0f", i ? " | " : "", cost, sec); res += b; } }
    catch (const std::exception& e) { res = std::string("ERR ") + e.what(); }
    ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count(); return res; };
  std::ifstream in(a[2]); std::string l; bool first = true;
  while (std::getline(in, l)) { auto tab = l.find('\t'); std::string js = l.substr(tab + 1); double ms, again;
    if (first) { run(js, ms); first = false; }
    forget(); reads(); auto u = use(); auto res = run(js, ms); auto v = use(); auto r = reads() + " |" + tables(); if (getenv("OWM_GRAPH")) { static int k = 0; graph_pages(k++); } auto res2 = run(js, again);
    printf("%s\t%.0f\t%.0f\t%ld\t%.0f\t%s%s\t%s\n", l.substr(0, tab).c_str(), ms, v.cpu - u.cpu, v.faults - u.faults, again, res.c_str(), res == res2 ? "" : " DIFFERENT AGAIN", r.c_str()); fflush(stdout); }
}
