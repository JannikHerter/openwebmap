// bench <valhalla.json> <requests.jsonl> [reps]: in-process requests; line: ms(first) ms(best) search-independent cost time length alts
#include "baldr/rapidjson_utils.h"
#include "baldr/graphreader.h"
#include "tyr/actor.h"
#include "worker.h"
#include "midgard/logging.h"
#include <boost/property_tree/ptree.hpp>
#include <chrono>
#include <fstream>
#include <iostream>
#include <time.h>
// first: wall ms of the first run (cold); best: cpu ms of this thread, best of the runs
double cpu() { timespec t; clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(int c, char** a) {
  valhalla::midgard::logging::Configure({{"type", ""}});
  boost::property_tree::ptree conf; rapidjson::read_json(a[1], conf); valhalla::tyr::actor_t act(conf, true); std::ifstream in(a[2]); int reps = c > 3 ? atoi(a[3]) : 1; std::string l;
  while (std::getline(in, l)) { auto tab = l.find('\t'); std::string name = l.substr(0, tab), js = l.substr(tab + 1); double first = 0, best = 1e9; std::string res;
    for (int r = 0; r < reps; ++r) { auto t = std::chrono::steady_clock::now(); double c0 = cpu(); valhalla::Api api;
      try { act.route(js, nullptr, &api); auto& d = api.directions(); res = ""; char b[200];
        for (int i = 0; i < api.trip().routes_size(); ++i) { double cost = 0, sec = 0, km = 0; for (auto& leg : api.trip().routes(i).legs()) { auto& n = leg.node(leg.node_size() - 1).cost().elapsed_cost(); cost += n.cost(); sec += n.seconds(); for (auto& nn : leg.node()) if (nn.has_edge()) km += nn.edge().length_km(); } snprintf(b, 200, "%s%.1f/%.0f/%.1f", i ? " | " : "", cost, sec, km); res += b; }
      } catch (const std::exception& e) { res = std::string("ERR ") + e.what(); }
      double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count(); if (!r) first = ms; best = std::min(best, cpu() - c0); }
    printf("%s\t%.0f\t%.0f\t%s\n", name.c_str(), first, best, res.c_str()); fflush(stdout); }
}
