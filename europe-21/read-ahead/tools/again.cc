// again <valhalla.json> <requests.tsv>: each request three times; CPU ms of each run in this thread and in the kernel
#include "baldr/rapidjson_utils.h"
#include "tyr/actor.h"
#include "worker.h"
#include "midgard/logging.h"
#include <boost/property_tree/ptree.hpp>
#include <fstream>
#include <sys/resource.h>
int main(int, char** a) { valhalla::midgard::logging::Configure({{"type", ""}}); boost::property_tree::ptree conf; rapidjson::read_json(a[1], conf); valhalla::tyr::actor_t act(conf, true);
  std::ifstream in(a[2]); std::string l; while (std::getline(in, l)) { auto t = l.find('\t'); std::string js = l.substr(t + 1), out, name = l.substr(0, t); size_t h = 0;
    for (int i = 0; i < 3; ++i) { rusage u, v; getrusage(RUSAGE_THREAD, &u); try { h = std::hash<std::string>()(act.route(js)); } catch (const std::exception& e) { out += e.what(); } getrusage(RUSAGE_THREAD, &v);
      auto ms = [](timeval x, timeval y) { return (y.tv_sec - x.tv_sec) * 1e3 + (y.tv_usec - x.tv_usec) / 1e3; }; char b[80]; snprintf(b, 80, "\t%.0f+%.0f", ms(u.ru_utime, v.ru_utime), ms(u.ru_stime, v.ru_stime)); out += b; }
    printf("%s%s\t%zu\n", name.c_str(), out.c_str(), h % 100000); fflush(stdout); } }
