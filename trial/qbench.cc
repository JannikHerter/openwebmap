#include <set>
#include "nigiri/routing/interval_estimate.h"
// The transit service's plans, straight through nigiri, on any timetable.
//   qbench gen TT N          → N questions per set (city, mid, long, short = 2-15, 30-300, 300-900 km), today's countries
//   qbench run TT QUERIES OUT [threads]   → per question: instructions, counters, journeys
// SET=city,mid  RT=1 (default: an empty realtime timetable, as on the server)  LIMIT=n per set
#include <fcntl.h>
#include <linux/perf_event.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <map>
#include <random>
#include <sstream>
#include <string>
#include <vector>
#include "cista/mmap.h"
#include "cista/serialization.h"
#include "geo/latlng.h"
#include "nigiri/rt/create_rt_timetable.h"
#include "nigiri/rt/frun.h"
#include "nigiri/rt/gtfsrt_update.h"
#include "nigiri/loader/build_lb_graph.h"
#include "nigiri/rt/rt_timetable.h"
#include "nigiri/routing/raptor/pong.h"
#include "nigiri/routing/raptor_search.h"
#include "nigiri/timetable.h"
using namespace nigiri; using namespace nigiri::routing;
struct counter { int fd; counter(unsigned type, unsigned long long cfg) { perf_event_attr a{}; a.size = sizeof a; a.type = type; a.config = cfg; a.exclude_kernel = 1; a.exclude_hv = 1; a.pinned = 1; fd = syscall(SYS_perf_event_open, &a, 0, -1, -1, 0); }
  unsigned long long get() const { unsigned long long v = 0; if (fd >= 0) if (read(fd, &v, 8) != 8) { fprintf(stderr, "counter lost\n"); std::abort(); } return v; } };
struct qq { std::string set; geo::latlng a, b; long t; bool arr; };
static std::string name(timetable const& t, location_idx_t l) { if (t.locations_.src_[l] == source_idx_t::invalid()) return std::string{t.locations_.ids_[l].view()}; return std::string{t.locations_.src_[l] == source_idx_t::invalid() ? "" : std::to_string(to_idx(t.locations_.src_[l]))} + ":" + std::string{t.locations_.ids_[l].view()}; }
static std::string env(char const* n, char const* d) { auto const* e = getenv(n); return std::string{e ? e : d}; }
// PAGES=2: the range search's page, by pong searches in small windows, the nearest one first
template <direction Dir>
routing_result windows(timetable const& tt, rt_timetable const* rtt, search_state& ss, raptor_state& rs, query const& q) {
  constexpr auto const kFwd = Dir == direction::kForward; static int const kFirst = std::stoi(env("WIN", "120")), kGrow = std::stoi(env("GROW", "2"));
  auto const est = interval_estimator<Dir>{tt, q}; auto iv = est.initial(std::get<interval<unixtime_t>>(q.start_time_)); auto outer = iv;
  auto all = std::vector<journey>{}; auto res = routing_result{}; auto st = std::map<std::string, std::uint64_t>{};
  auto const key = [](journey const& j) { return j.start_time_; }; auto const need = q.min_connection_count_; auto size = duration_t{kFirst}; auto n_win = 0U;
  while (true) {
    auto left = outer;
    while (left.size() > duration_t{0} && all.size() < need) {
      auto const n = std::min(size, std::chrono::duration_cast<duration_t>(left.size()));
      auto const part = kFwd ? interval<unixtime_t>{left.to_ - n, left.to_} : interval<unixtime_t>{left.from_, left.from_ + n};
      (kFwd ? left.to_ : left.from_) = kFwd ? part.from_ : part.to_;
      auto pq = q; pq.start_time_ = part; pq.extend_interval_earlier_ = pq.extend_interval_later_ = false; pq.min_connection_count_ = 0;
      auto r = pong_search(tt, rtt, ss, rs, pq, Dir, std::chrono::seconds{1000}); ++n_win;
      for (auto const& [k, v] : r.algo_stats_) st[k] += v;
      res.search_stats_.n_execute_fwd_ += r.search_stats_.n_execute_fwd_; res.search_stats_.n_execute_bwd_ += r.search_stats_.n_execute_bwd_;
      auto const before = all.size(); for (auto const& j : *r.journeys_) if (part.contains(key(j))) all.push_back(j);
      if (all.size() == before) size *= kGrow;
    }
    if (all.size() >= need) break;
    auto const next = est.extension(iv, static_cast<unsigned>(need - all.size()));
    if (next == iv) break;
    outer = next.from_ != iv.from_ ? interval<unixtime_t>{next.from_, iv.from_} : interval<unixtime_t>{iv.to_, next.to_}; iv = next; ++res.search_stats_.interval_extensions_;
  }
  if (all.size() >= need) {   // up to the start time that has the last one needed
    std::sort(all.begin(), all.end(), [&](auto&& x, auto&& y) { return kFwd ? key(x) > key(y) : key(x) < key(y); }); auto const last = key(all[need - 1]);
    std::erase_if(all, [&](auto&& j) { return kFwd ? key(j) < last : key(j) > last; }); (kFwd ? iv.from_ : iv.to_) = kFwd ? last : last + duration_t{1};
  }
  if (env("WINLOG", "0") == "1") fprintf(stderr, "windows %u\n", n_win);
  std::sort(all.begin(), all.end(), [](journey const& a, journey const& b) { return std::tuple{a.start_time_, a.transfers_} < std::tuple{b.start_time_, b.transfers_}; });
  ss.results_.els_ = std::move(all); res.journeys_ = &ss.results_; res.interval_ = iv; res.algo_stats_ = std::move(st); return res;
}
int main(int argc, char** argv) {
  std::string const mode = argv[1]; 
  auto fd = open(argv[2], O_RDONLY); std::size_t const len = lseek(fd, 0, SEEK_END);
  auto* p = static_cast<std::uint8_t*>(mmap(nullptr, len, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0));
  if (getenv("NOAHEAD")) madvise(p, len, MADV_RANDOM);   // only the pages it touches, for counting them
  auto& tt = *cista::deserialize<timetable, cista::kDefaultMode>(p, p + len); tt.resolve();
  auto const& pos = tt.locations_.coordinates_;
  if (mode == "order") {   // do vehicles of a route overtake each other anywhere?
    long routes = 0, times = 0, day = 0, mam = 0;
    for (auto r = route_idx_t{0U}; r != tt.n_routes(); ++r) { ++routes; auto const n = tt.route_location_seq_[r].size(); auto const tr = tt.route_transport_ranges_[r];
      for (auto s = 0U; s != n; ++s) for (auto ev : {event_type::kArr, event_type::kDep}) { if ((s == 0 && ev == event_type::kArr) || (s + 1 == n && ev == event_type::kDep)) continue;
        auto const first = tt.event_mam(r, *tr.begin(), static_cast<stop_idx_t>(s), ev); auto prev = first; for (auto const t : tr) { auto const x = tt.event_mam(r, t, static_cast<stop_idx_t>(s), ev); ++times; day += x.days() != first.days(); mam += x.mam() < prev.mam(); prev = x; } } }
    printf("%ld routes, %ld times: %ld on another day than the route's first vehicle, %ld before the vehicle ahead\n", routes, times, day, mam); return 0; }
  if (mode == "gen") {
    std::mt19937 g{20261223}; std::vector<double> w; std::vector<location_idx_t> ls;
    for (auto l = location_idx_t{0U}; l != tt.n_locations(); ++l) { auto const x = pos[l]; auto const imp = tt.locations_.location_importance_[l];
      if (imp > 0 && x.lat_ > 45.8 && x.lat_ < 55.1 && x.lng_ > 3.3 && x.lng_ < 15.1) { ls.push_back(l); w.push_back(std::sqrt(imp)); } }
    std::discrete_distribution<std::size_t> pick(w.begin(), w.end()); std::uniform_real_distribution<double> u(-1, 1);
    struct s { char const* n; double lo, hi; }; int const n = atoi(argv[3]);
    for (auto const& k : {s{"city", 2e3, 15e3}, s{"mid", 30e3, 300e3}, s{"long", 300e3, 900e3}, s{"near", 500, 2e3}})
      for (int i = 0; i < n;) { auto const jit = [&](geo::latlng x) { return geo::latlng{x.lat_ + u(g) * .004, x.lng_ + u(g) * .006}; };
        auto const a = pos[ls[pick(g)]]; auto b = a; bool ok = false; for (int j = 0; j < (k.hi < 2e4 ? 20000 : 500) && !ok; ++j) { b = pos[ls[pick(g)]]; auto const d = geo::distance(a, b); ok = d >= k.lo && d <= k.hi; }
        if (!ok) continue; auto const x = k.hi < 3e3 ? a : jit(a), y = k.hi < 3e3 ? b : jit(b); long const day = std::uniform_int_distribution<>(1, 21)(g), mi = std::uniform_int_distribution<>(5 * 60, 21 * 60)(g);
        printf("%s %.5f %.5f %.5f %.5f %ld %d\n", k.n, x.lat_, x.lng_, y.lat_, y.lng_, 1798070400L + day * 86400 + mi * 60, int(std::uniform_int_distribution<>(0, 4)(g) == 0)); ++i; }
    return 0; }
  std::vector<qq> qs; { std::ifstream in(argv[3]); qq q; int a; auto const sets = "," + env("SET", "city,mid,long") + ","; int const lim = stoi(env("LIMIT", "100000")); std::map<std::string, int> c; int const shard = stoi(env("SHARD", "0")), shards = stoi(env("SHARDS", "1"));
    while (in >> q.set >> q.a.lat_ >> q.a.lng_ >> q.b.lat_ >> q.b.lng_ >> q.t >> a) { q.arr = a; if (sets.find("," + q.set + ",") != std::string::npos && c[q.set]++ < lim && (c[q.set] - 1) % shards == shard) qs.push_back(q); } }
#ifdef COUNTS
  g_far.resize(tt.n_locations());
#endif
#include "foot.inc"
#ifdef BOARDABLE
  if (env("BOARD", "1") == "1") { for (auto& b : g_boardable) b.resize(tt.n_locations()); for (auto r = route_idx_t{0U}; r != tt.n_routes(); ++r) { if (tt.bitfields_[tt.route_traffic_days_[r]].none()) continue; auto const seq = tt.route_location_seq_[r]; for (auto i = 0U; i != seq.size(); ++i) { auto const x = stop{seq[i]}; if (i + 1U != seq.size() && x.in_allowed()) g_boardable[0].set(to_idx(x.location_idx()), true); if (i != 0U && x.out_allowed()) g_boardable[1].set(to_idx(x.location_idx()), true); } } }
#endif
  auto rtt = std::optional<rt_timetable>{}; if (env("RT", "1") == "1") {
    // RTLIST: lines "source tag file" of recorded messages, applied as MOTIS does each minute; ROUNDS times
    auto const day = date::sys_days{date::year{2026} / 12 / stoi(env("RTDAY", "23"))}; rtt = rt::create_rt_timetable(tt, day);
    if (auto const list = env("RTLIST", ""); !list.empty()) {
      struct feed { unsigned src; std::string tag, data; }; std::vector<feed> fs; std::ifstream in(list); feed f; std::string path;
      while (in >> f.src >> f.tag >> path) { std::ifstream b(path, std::ios::binary); f.data.assign(std::istreambuf_iterator<char>(b), {}); fs.push_back(f); }
      counter li(0, PERF_COUNT_HW_INSTRUCTIONS); std::ofstream ro(std::string{argv[4]} + ".rt");
      for (int r = 0, n = stoi(env("ROUNDS", "3")); r != n; ++r) {
        auto const i0 = li.get(); auto const t0 = std::chrono::steady_clock::now(); auto x = rt::create_rt_timetable(tt, day); long ok = 0, all = 0;
        for (auto const& y : fs) { auto const st = rt::gtfsrt_update_buf(tt, x, source_idx_t{static_cast<cista::base_t<source_idx_t>>(y.src)}, y.tag, y.data); ok += st.total_entities_success_; all += st.total_entities_; if (r == 0) ro << "F " << y.tag << " " << st.total_entities_success_ << " of " << st.total_entities_ << "\n"; }
        printf("live round %d: %.3f Ginstr, %.0f ms, %zu feeds, %ld of %ld entities, %u changed trips\n", r, (li.get() - i0) / 1e9, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(), fs.size(), ok, all, x.n_rt_transports()); rtt = std::move(x); }
      for (auto t = rt_transport_idx_t{0U}; t != rtt->n_rt_transports(); ++t) { auto const fr = rt::frun::from_rt(tt, &*rtt, t); ro << to_idx(t) << (fr.is_cancelled() ? " cancelled" : "");
        for (auto i = stop_idx_t{0U}; i != fr.size(); ++i) for (auto const ev : {event_type::kArr, event_type::kDep}) if (ev == event_type::kArr ? i != 0U : i + 1U != fr.size()) ro << " " << fr[i].time(ev).time_since_epoch().count() << "/" << fr[i].scheduled_time(ev).time_since_epoch().count(); ro << "\n"; }
      if (qs.empty()) return 0; } }
  auto const offs = [&](geo::latlng const& c) { std::vector<offset> o; double const dy = 900 / 111195., dx = dy / std::cos(c.lat_ * M_PI / 180);
    geo::box b; std::array<float, 2> const mi{float(c.lng_ - dx), float(c.lat_ - dy)}, ma{float(c.lng_ + dx), float(c.lat_ + dy)};
    tt.locations_.rtree_.search(mi, ma, [&](auto, auto, location_idx_t const l) { auto const d = geo::distance(c, pos[l]); if (d <= 900 && tt.locations_.src_[l] != source_idx_t::invalid()) o.emplace_back(l, duration_t{int(d * 1.3 / 1.2 / 60 + 1)}, transport_mode_t{}); return true; });
    std::sort(o.begin(), o.end(), [](auto const& x, auto const& y) { return std::tuple{x.duration_, x.target_} < std::tuple{y.duration_, y.target_}; }); return o; };
  std::ofstream out(argv[4]); counter ins(0, PERF_COUNT_HW_INSTRUCTIONS), cyc(0, PERF_COUNT_HW_CPU_CYCLES);
  struct sum { std::vector<double> i, c; std::map<std::string, double> st; int found = 0; }; std::map<std::string, sum> S;
  int n = 0; for (auto const& x : qs) {
    query q; auto const t = unixtime_t{i32_minutes{x.t / 60}}; q.start_time_ = x.arr ? interval<unixtime_t>{t - duration_t{60}, t} : interval<unixtime_t>{t, t + duration_t{60}};
    q.start_match_mode_ = q.dest_match_mode_ = location_match_mode::kIntermodal; q.start_ = offs(x.a); q.destination_ = offs(x.b); if (x.arr) std::swap(q.start_, q.destination_);
    q.prf_idx_ = static_cast<profile_idx_t>(stoi(env("PRF", "0"))); q.min_connection_count_ = 5; q.extend_interval_earlier_ = x.arr; q.extend_interval_later_ = !x.arr;
#ifdef COUNTS
    { auto const m = geo::latlng{(x.a.lat_ + x.b.lat_) / 2, (x.a.lng_ + x.b.lng_) / 2}; auto const rad = geo::distance(x.a, x.b) * 0.75 + 30000; for (auto l = 0U; l != tt.n_locations(); ++l) { auto const y = pos[location_idx_t{l}]; g_far[l] = std::abs(y.lat_ - m.lat_) * 111195 > rad || std::abs(y.lng_ - m.lng_) * 111195 * std::cos(m.lat_ * M_PI / 180) > rad; } }
#endif
    if (env("VIA", "0") != "0") {   // the busiest stop within 25 km of the midpoint; VIA: minutes to stay + 1
      auto const m = geo::latlng{(x.a.lat_ + x.b.lat_) / 2, (x.a.lng_ + x.b.lng_) / 2}; auto const r = std::min(25000., geo::distance(x.a, x.b) / 3); auto best = location_idx_t::invalid(); float imp = 0;
      double const dy = r / 111195., dx = dy / std::cos(m.lat_ * M_PI / 180); std::array<float, 2> const mi{float(m.lng_ - dx), float(m.lat_ - dy)}, ma{float(m.lng_ + dx), float(m.lat_ + dy)};
      tt.locations_.rtree_.search(mi, ma, [&](auto, auto, location_idx_t const l) { if (tt.locations_.location_importance_[l] > imp) { imp = tt.locations_.location_importance_[l]; best = l; } return true; });
      if (best != location_idx_t::invalid()) q.via_stops_.push_back({.location_ = best, .stay_ = duration_t{stoi(env("VIA", "0")) - 1}});
    }
    // BOTH=1: the first page as MOTIS asks it and by nigiri's range search: trips only one of them has, in the time both looked at
    if (env("BOTH", "0") != "0") {
      auto const dir = x.arr ? direction::kBackward : direction::kForward; search_state s1, s2; raptor_state r1, r2;
      auto const pr = pong_search(tt, nullptr, s1, r1, q, dir, std::chrono::seconds{1000}); auto const a1 = pr.journeys_->els_; auto const i1 = pr.interval_;
      auto const rr = raptor_search(tt, nullptr, s2, r2, q, dir, std::chrono::seconds{1000}); auto const i2 = rr.interval_;
      auto const from = std::max(i1.from_, i2.from_), to = std::min(i1.to_, i2.to_); std::set<std::tuple<long, long, int>> A, B;
      auto const put = [&](auto const& js, auto& o) { for (auto const& j : js) { auto const st = x.arr ? j.arrival_time() : j.departure_time(); if (st >= from && st < to) o.emplace(j.departure_time().time_since_epoch().count(), j.arrival_time().time_since_epoch().count(), int(j.transfers_)); } };
      put(a1, A); put(rr.journeys_->els_, B); int only_a = 0, only_b = 0; for (auto const& t : A) only_a += !B.contains(t); for (auto const& t : B) only_b += !A.contains(t);
      static long sq = 0, sa = 0, sb = 0, sB = 0, bad = 0; ++sq; sa += only_a; sb += only_b; sB += B.size(); bad += only_b > 0;
      if (only_b) { out << x.set << " " << n << " arr " << x.arr << " range " << B.size() << " first page " << A.size() << " missing"; for (auto const& t : B) if (!A.contains(t)) out << " " << std::get<0>(t) << "-" << std::get<1>(t) << "/" << std::get<2>(t); out << "\n"; }
      ++n; if (n == int(qs.size())) printf("%ld questions, %ld trips by range search; the first page misses %ld (in %ld questions), has %ld others\n", sq, sB, sb, bad, sa); continue;
    }
    // PAGES=1: the pages against the search's direction ("earlier" of a depart-at search, "later" of an arrive-by one): MOTIS' range search
    if (env("PAGES", "0") != "0") {
      auto const n_page = std::size_t{5}; auto cursor = x.arr ? t : t;
      for (int pg = 0; pg < 2; ++pg) {
        auto pq = q; pq.start_time_ = x.arr ? interval<unixtime_t>{cursor, cursor + duration_t{120}} : interval<unixtime_t>{cursor - duration_t{120}, cursor};
        pq.extend_interval_earlier_ = !x.arr; pq.extend_interval_later_ = x.arr; search_state ps; raptor_state prs;
        auto const i1 = ins.get(), c1 = cyc.get(); routing_result pr; if (env("PAGES", "0") == "1") pr = raptor_search(tt, rtt ? &*rtt : nullptr, ps, prs, pq, x.arr ? direction::kBackward : direction::kForward, std::chrono::seconds{1000});
        else pr = x.arr ? windows<direction::kBackward>(tt, rtt ? &*rtt : nullptr, ps, prs, pq) : windows<direction::kForward>(tt, rtt ? &*rtt : nullptr, ps, prs, pq);
        auto const gi = (ins.get() - i1) / 1e9, gc = (cyc.get() - c1) / 1e9; auto& s = S[x.set]; s.i.push_back(gi); s.c.push_back(gc); auto st = pr.search_stats_.to_map(); auto js = pr.journeys_->els_;
        for (auto const& [k, v] : pr.algo_stats_) s.st[k] += v; for (auto const& [k, v] : st) s.st[k] += v;
        out << "Q " << n++ << " " << x.set << " page " << pg << (x.arr ? " later" : " earlier") << " J " << js.size() << " \n"; s.found += !js.empty();
        for (auto const& j : js) { out << " " << j.departure_time().time_since_epoch().count() << " " << j.arrival_time().time_since_epoch().count() << " " << int(j.transfers_); for (auto const& l : j.legs_) { out << " | " << name(tt, l.from_) << ">" << name(tt, l.to_) << " " << l.dep_time_.time_since_epoch().count() << "-" << l.arr_time_.time_since_epoch().count(); if (std::holds_alternative<journey::run_enter_exit>(l.uses_)) out << " T" << std::get<journey::run_enter_exit>(l.uses_).r_.t_.t_idx_; } out << "\n"; }
        out << "V " << pr.interval_.from_.time_since_epoch().count() << " " << pr.interval_.to_.time_since_epoch().count() << "\n";
        out << "I " << gi << " " << gc << " f " << pr.algo_stats_["n_footpaths_visited"] << " r " << pr.algo_stats_["n_routes_visited"] << " t " << pr.algo_stats_["n_earliest_trip_calls"] << " u " << pr.algo_stats_["n_earliest_arrival_updated_by_footpath"] << " x " << st["n_execute_fwd"] + st["n_execute_bwd"] << " e " << st["interval_extensions"] << "\n";
        cursor = x.arr ? pr.interval_.to_ : pr.interval_.from_;
        if (js.size() > n_page) { std::vector<unixtime_t> d; for (auto const& j : js) d.push_back(x.arr ? j.arrival_time() : j.departure_time()); std::sort(d.begin(), d.end()); cursor = x.arr ? d[n_page - 1] + duration_t{1} : d[d.size() - n_page]; }
      }
      continue;
    }
#ifdef NIGIRI_WHERE
    static std::ofstream wout(std::string{argv[4]} + ".where"); g_where.assign(tt.n_routes(), {});
    fprintf(stderr, "## Q %d %s\n", n, x.set.c_str());
#endif
    auto const i0 = ins.get(), c0 = cyc.get(); search_state ss; raptor_state rs; routing_result r;
    std::string err; try { r = pong_search(tt, rtt ? &*rtt : nullptr, ss, rs, q, x.arr ? direction::kBackward : direction::kForward, std::chrono::seconds{1000}); } catch (std::exception const& e) { err = e.what(); }
    auto const gi = (ins.get() - i0) / 1e9, gc = (cyc.get() - c0) / 1e9; auto& s = S[x.set]; s.i.push_back(gi); s.c.push_back(gc); for (auto const& [k, v] : r.algo_stats_) s.st[k] += v; for (auto const& [k, v] : r.search_stats_.to_map()) s.st[k] += v;
#ifdef NIGIRI_WHERE
    { std::map<int, std::array<double, 9>> by; for (auto rr = 0U; rr != tt.n_routes(); ++rr) { auto const& w = g_where[rr]; if (w[0] == 0) continue; auto const l0 = stop{tt.route_location_seq_[route_idx_t{rr}][0]}.location_idx(); auto& y = by[int(to_idx(tt.locations_.src_[l0]))]; for (int z = 0; z < 9; ++z) if (z != 3) y[z] += w[z]; ++y[3]; }
      for (auto const& [src, y] : by) wout << n << " " << x.set << " " << src << " " << y[0] << " " << y[1] << " " << y[2] << " " << y[3] << " " << y[4] << " " << y[5] << " " << y[6] << " " << y[7] << " " << y[8] << "\n"; }
#endif
    out << "Q " << n++ << " " << x.set << " offs " << q.start_.size() << " " << q.destination_.size() << " J " << (r.journeys_ ? r.journeys_->size() : 0) << " " << err << "\n"; s.found += r.journeys_ && r.journeys_->size() > 0;
    if (r.journeys_) for (auto const& j : *r.journeys_) { out << " " << j.departure_time().time_since_epoch().count() << " " << j.arrival_time().time_since_epoch().count() << " " << int(j.transfers_); 
      if (env("LEGS", "1") == "1") for (auto const& l : j.legs_) { out << " | " << name(tt, l.from_) << ">" << name(tt, l.to_) << " " << l.dep_time_.time_since_epoch().count() << "-" << l.arr_time_.time_since_epoch().count(); if (std::holds_alternative<journey::run_enter_exit>(l.uses_)) out << " T" << std::get<journey::run_enter_exit>(l.uses_).r_.t_.t_idx_; } out << "\n"; }
    out << "I " << gi << " " << gc << " f " << r.algo_stats_["n_footpaths_visited"] << " r " << r.algo_stats_["n_routes_visited"] << " t " << r.algo_stats_["n_earliest_trip_calls"] << " u " << r.algo_stats_["n_earliest_arrival_updated_by_footpath"] << " x " << r.search_stats_.to_map()["n_execute_fwd"] + r.search_stats_.to_map()["n_execute_bwd"] << "\n"; }
#ifdef COUNTS
  for (int p1 = 0; p1 < 2; ++p1) for (int kn = 0; kn < 2; ++kn) for (int k = 1; k < 10; ++k) { auto const& c = g_c[p1][kn][k]; if (c[0] > 200000) fprintf(stderr, "%s, arrival %s, round %d: lookups %.1fM (%.0f%% outside the box) lines %.1fM stops %.1fM\n", p1 ? "pong" : "ping", kn ? "known  " : "unknown", k, c[0] / 1e6, 100. * c[3] / c[0], c[1] / 1e6, c[2] / 1e6); }
#endif
  for (auto& [k, s] : S) { auto i = s.i; std::sort(i.begin(), i.end()); double a = 0, b = 0; for (auto v : s.i) a += v; for (auto v : s.c) b += v;
    printf("%-5s n %zu found %d | Ginstr sum %.1f p50 %.3f p95 %.3f | Gcyc %.1f |", k.c_str(), i.size(), s.found, a, i[i.size() / 2], i[i.size() * 95 / 100], b);
    for (auto const& [a1, b1] : std::initializer_list<std::pair<char const*, char const*>>{{"fp", "n_footpaths_visited"}, {"fpupd", "n_earliest_arrival_updated_by_footpath"}, {"routes", "n_routes_visited"}, {"trips", "n_earliest_trip_calls"}, {"rupd", "n_earliest_arrival_updated_by_route"}, {"fwd", "n_execute_fwd"}, {"bwd", "n_execute_bwd"}}) printf(" %s %.2fM", a1, s.st[b1] / 1e6); printf("\n"); }
}
