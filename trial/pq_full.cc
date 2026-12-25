// ---- pq_full.cc: random searches with everything MOTIS can ask for; every question says what it covers (tools/cover.py)
#include <set>
#include "nigiri/loader/build_lb_graph.h"
#include "nigiri/routing/limits.h"
#include "nigiri/routing/raptor/raptor.h"
#include "nigiri/routing/search.h"
namespace full {
// The referee: no quick search, no lower bounds, so nothing is left out early.
template <direction D, bool Rt, via_offset_t V>
struct referee : public routing::raptor<D, Rt, V, routing::search_mode::kOneToOne> {
  using routing::raptor<D, Rt, V, routing::search_mode::kOneToOne>::raptor;
  static constexpr auto const kQuickSearch = false; static constexpr auto const kUseLowerBounds = false;
};
template <direction D, via_offset_t V>
routing::routing_result judge(timetable const& tt, rt_timetable const* rtt, routing::search_state& s, routing::raptor_state& a, routing::query q) {
  [&](auto& lb) { if constexpr (requires { lb.init_zero(1U); }) lb.init_zero(tt.n_locations()); else lb.assign(tt.n_locations(), 0U); }(s.travel_time_lower_bound_);
  return rtt == nullptr ? routing::search<D, referee<D, false, V>>{tt, rtt, s, a, std::move(q), std::nullopt}.execute() : routing::search<D, referee<D, true, V>>{tt, rtt, s, a, std::move(q), std::nullopt}.execute();
}
template <direction D>
routing::routing_result judge(timetable const& tt, rt_timetable const* rtt, routing::search_state& s, routing::raptor_state& a, routing::query q) {
  q.sanitize(tt); auto const n = q.via_stops_.size();
  return n == 0 ? judge<D, 0>(tt, rtt, s, a, std::move(q)) : n == 1 ? judge<D, 1>(tt, rtt, s, a, std::move(q)) : judge<D, 2>(tt, rtt, s, a, std::move(q));
}
constexpr auto const kN = 30;
using rng_t = std::mt19937;
int rnd(rng_t& g, int const a, int const b) { return std::uniform_int_distribution<int>{a, b}(g); }
bool p(rng_t& g, int const percent) { return rnd(g, 1, 100) <= percent; }
std::string hms(int const m) { return fmt::format("{:02}:{:02}:00", m / 60, m % 60); }

// A way with few changes that ends late (or begins early): ride, walk, ride a rare line. And a quick one with one change more.
struct plan { int one_, far_, near_; bool fwd_; };
struct world { timetable tt_; sys_days base_; int style_; int n_core_; std::vector<plan> plans_; };

// style 0: few trips on few days, 1: busy, slow and fast lines between few stops, 2: a town (many short trips), 3: nights and several days, 4: like 1 with walks between most stops
void make(rng_t& g, world& w) {
  auto const style = w.style_ = getenv("STYLE") != nullptr ? atoi(getenv("STYLE")) : rnd(g, 0, 4);
  auto const core = w.n_core_ = style == 1 || style == 4 ? rnd(g, 6, 12) : style == 2 ? 16 : kN;
  auto const dst = p(g, 40);
  auto const monday = w.base_ = dst ? sys_days{2026_y / October / 12} : sys_days{2026_y / June / 1};
  auto const date = [&](int const d) { return fmt::format("{:%Y%m%d}", monday + date::days{d}); };
  auto const berlin = p(g, 50);
  auto stops = std::string{}, transfers = std::string{}, calendar = std::string{}, dates = std::string{}, routes = std::string{}, trips = std::string{}, times = std::string{}, freq = std::string{};
  auto lat = 48.0, lon = 8.0;
  for (auto i = 0; i != kN; ++i) {
    if (i % 5 != 1) { lat = 48.0 + rnd(g, 0, 1000) / 400.0; lon = 8.0 + rnd(g, 0, 1000) / 400.0; } else { lat += 0.0006; }   // some within the linking distance
    if (i % 10 == 0) stops += fmt::format("P{0},P{0},{1:.5f},{2:.5f},1,,\n", i / 10, lat, lon);
    auto const parent = i % 10 < 3 && p(g, 70);   // platforms of a station
    stops += fmt::format("S{0},S{0},{1:.5f},{2:.5f},0,{3},{4}\n", i, lat, lon, parent ? fmt::format("P{}", i / 10) : "", rnd(g, 0, 5) == 0 ? 2 : 1);
  }
  auto const n_walks = style == 4 ? rnd(g, 15, 60) : rnd(g, 0, 2) * rnd(g, 5, 25);
  auto seen = std::set<std::pair<int, int>>{};
  for (auto i = 0; i != n_walks; ++i) {
    auto const a = rnd(g, 0, core - 1), b = rnd(g, 0, core - 1), t = p(g, 80) ? 2 : rnd(g, 0, 3), d = (p(g, 60) ? rnd(g, 1, 12) : rnd(g, 10, 60)) * 60;
    if (!seen.emplace(a, b).second) continue;
    transfers += fmt::format("S{},S{},{},{}\n", a, b, t, d);
    if (p(g, 60) && seen.emplace(b, a).second) transfers += fmt::format("S{},S{},{},{}\n", b, a, t, d);
  }
  if (p(g, 50)) for (auto n = rnd(g, 1, 3); n != 0; --n) {
    auto s = std::vector<int>(static_cast<std::size_t>(core)); std::iota(begin(s), end(s), 0); std::shuffle(begin(s), end(s), g);
    auto const [one, g1, g2, near, from, to] = std::array{s[0], s[1], s[2], s[3], s[4], s[5]}; auto const fwd = p(g, 50);
    w.plans_.push_back({one, fwd ? to : from, near, fwd}); auto const c = static_cast<int>(w.plans_.size()) - 1;
    transfers += fmt::format("S{},S{},2,{}\n", from, to, rnd(g, 1, 30) * 60);
    auto const line = [&](int const no, int const a, int const b, int const every, int const lo, int const hi) {
      auto const id = 30 + c * 6 + no; calendar += fmt::format("C{},1,1,1,1,1,1,1,{},{}\n", id, date(0), date(20)); routes += fmt::format("R{0},DTA,R{0},,3\n", id);
      auto x = 0; for (auto t = lo + rnd(g, 0, every); t < hi; t += std::max(1, every + rnd(g, -every / 4, every / 4)), ++x) {
        trips += fmt::format("R{},C{},T{}_{},,1,1,1\n", id, id, id, x); times += fmt::format("T{0}_{1},{2},{2},S{3},0,0,0\nT{0}_{1},{4},{4},S{5},1,0,0\n", id, x, hms(t), a, hms(t + rnd(g, 5, 60)), b); }
    };
    auto const often = rnd(g, 20, 120), rare = rnd(g, 300, 1400);
    if (fwd) { line(0, one, g1, often, 0, 1440); line(1, g1, g2, often, 0, 1440); line(2, g2, near, often, 0, 1440); line(3, one, from, often, 0, 1440); line(4, to, near, rare, 0, 1440); }
    else { line(0, near, g1, often, 0, 1440); line(1, g1, g2, often, 0, 1440); line(2, g2, one, often, 0, 1440); line(3, to, one, often, 0, 1440); line(4, near, from, rare, 0, 1440); }
  }
  auto const kinds = std::array{0, 1, 2, 3, 100, 109, 700, 900, 4};
  auto const n_routes = style == 2 ? 30 : 25;
  for (auto r = 0; r != n_routes; ++r) {
    calendar += fmt::format("C{},", r);
    for (auto d = 0; d != 7; ++d) calendar += (style == 1 || style == 2 || style == 4) || p(g, 35) ? "1," : "0,";
    calendar += fmt::format("{},{}\n", date(0), date(20));
    for (auto i = 0, n = rnd(g, 0, 2); i != n; ++i) dates += fmt::format("C{},{},{}\n", r, date(i * 7 + rnd(g, 0, 6)), rnd(g, 1, 2));
    routes += fmt::format("R{0},DTA,R{0},,{1}\n", r, kinds[static_cast<std::size_t>(rnd(g, 0, 8))]);
    auto seq = std::vector<int>(static_cast<std::size_t>(core));
    std::iota(begin(seq), end(seq), 0); std::shuffle(begin(seq), end(seq), g);
    seq.resize(static_cast<std::size_t>(rnd(g, 2, std::min(core, style == 2 ? 10 : 6))));
    if (p(g, 12)) seq.push_back(seq.front());   // a loop
    auto const slowest = style == 1 || style == 4 ? (r % 2 == 0 ? 30 : 300) : style == 2 ? rnd(g, 4, 20) : style == 3 ? 400 : 120;
    auto const n_trips = style == 1 || style == 4 ? rnd(g, 5, 21) : style == 2 ? rnd(g, 10, 40) : rnd(g, 1, 4);
    auto const in = p(g, 20) ? rnd(g, 0, 5) : -1, out = p(g, 20) ? rnd(g, 0, 5) : -1;
    for (auto t = 0; t != n_trips; ++t) {
      auto const block = p(g, 15) ? fmt::format("B{}_{}", r, t) : "";
      auto time = style == 3 && p(g, 50) ? rnd(g, 20 * 60, 30 * 60) : rnd(g, 0, 24 * 60 - 1);
      auto const one = [&](std::string const& id, std::vector<int> const& s) {
        trips += fmt::format("R{},C{},{},{},{},{},{}\n", r, r, id, block, rnd(g, 0, 2), rnd(g, 0, 2), rnd(g, 0, 2));
        for (auto x = 0U; x != s.size(); ++x) {
          auto const arr = time; if (x != 0U && p(g, 30)) time += rnd(g, 0, 10);
          times += fmt::format("{},{},{},S{},{},{},{}\n", id, hms(arr), hms(time), s[x], x, static_cast<int>(x) == in ? 1 : 0, static_cast<int>(x) == out ? 1 : 0);
          time += rnd(g, std::max(1, slowest / 24), slowest);
        }
      };
      one(fmt::format("T{}_{}", r, t), seq);
      if (!block.empty()) {   // goes on as another trip: stay seated
        auto next = std::vector<int>{seq.back()}; for (auto x = 0; x != 3; ++x) { auto const s = rnd(g, 0, core - 1); if (s != next.back()) next.push_back(s); }
        if (next.size() > 1) one(fmt::format("U{}_{}", r, t), next);
      } else if (p(g, 5)) {
        auto const from = rnd(g, 0, 20 * 60); freq += fmt::format("T{}_{},{},{},{}\n", r, t, hms(from), hms(from + rnd(g, 30, 200)), rnd(g, 5, 60) * 60);
      }
    }
  }
  auto& tt = w.tt_;
  tt.date_range_ = {monday, monday + date::days{21}};
  register_special_stations(tt);
  auto files = fmt::format(
      "# agency.txt\nagency_id,agency_name,agency_url,agency_timezone\nDTA,DTA,,{}\n\n"
      "# stops.txt\nstop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,wheelchair_boarding\n{}\n"
      "# transfers.txt\nfrom_stop_id,to_stop_id,transfer_type,min_transfer_time\n{}\n"
      "# calendar.txt\nservice_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n{}\n"
      "# calendar_dates.txt\nservice_id,date,exception_type\n{}\n"
      "# routes.txt\nroute_id,agency_id,route_short_name,route_long_name,route_type\n{}\n"
      "# trips.txt\nroute_id,service_id,trip_id,block_id,bikes_allowed,cars_allowed,wheelchair_accessible\n{}\n"
      "# stop_times.txt\ntrip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n{}\n",
      berlin ? "Europe/Berlin" : "Etc/UTC", stops, transfers, calendar, dates, routes, trips, times);
  if (!freq.empty()) files += "# frequencies.txt\ntrip_id,start_time,end_time,headway_secs\n" + freq + "\n";
  load_timetable({}, source_idx_t{0}, mem_dir::read(files), tt);
  finalize(tt);
  for (auto const prf : {profile_idx_t{1U}, profile_idx_t{2U}, profile_idx_t{3U}}) {   // on foot, wheelchair, car: walks of their own
    auto const n = tt.n_locations(); auto fps = std::vector<std::vector<footpath>>(n), in = std::vector<std::vector<footpath>>(n);
    for (auto i = 0, m = rnd(g, 5, 40); i != m; ++i) {
      auto const a = tt.locations_.location_id_to_idx_.at({fmt::format("S{}", rnd(g, 0, core - 1)), source_idx_t{0}}), b = tt.locations_.location_id_to_idx_.at({fmt::format("S{}", rnd(g, 0, core - 1)), source_idx_t{0}});
      if (a == b || std::any_of(begin(fps[to_idx(a)]), end(fps[to_idx(a)]), [&](footpath const f) { return f.target() == b; })) continue;
      auto const d = duration_t{rnd(g, 1, 45)}; fps[to_idx(a)].emplace_back(b, d); in[to_idx(b)].emplace_back(a, d);
    }
    tt.locations_.footpaths_out_[prf].clear(); tt.locations_.footpaths_in_[prf].clear();
    auto const by = [](footpath const a, footpath const b) { return std::pair{a.duration(), a.target()} < std::pair{b.duration(), b.target()}; };
    for (auto l = 0U; l != n; ++l) { std::sort(begin(fps[l]), end(fps[l]), by); std::sort(begin(in[l]), end(in[l]), by); tt.locations_.footpaths_out_[prf].emplace_back(fps[l]); tt.locations_.footpaths_in_[prf].emplace_back(in[l]); }
    build_lb_graph<direction::kForward>(tt, prf); build_lb_graph<direction::kBackward>(tt, prf);
  }
}

rt_timetable live(rng_t& g, world const& w, std::ostream& info) {
  auto const& tt = w.tt_; auto const today = w.base_ + date::days{p(g, 80) ? 7 : rnd(g, 5, 13)};
  auto rtt = rt::create_rt_timetable(tt, today);
  auto msg = transit_realtime::FeedMessage{};
  msg.mutable_header()->set_gtfs_realtime_version("2.0"); msg.mutable_header()->set_incrementality(transit_realtime::FeedHeader_Incrementality_FULL_DATASET);
  auto const epoch = [](sys_days const d, int const m) { return static_cast<std::int64_t>(d.time_since_epoch().count()) * 86400 + m * 60; };
  msg.mutable_header()->set_timestamp(static_cast<std::uint64_t>(epoch(today, 0)));
  auto const amount = rnd(g, 0, 3) * 30;
  for (auto i = 0; i != amount; ++i) {
    auto* const e = msg.add_entity(); e->set_id(fmt::format("{}", i)); auto* const u = e->mutable_trip_update(); auto* const td = u->mutable_trip();
    auto const day = today + date::days{rnd(g, -1, 2)}; td->set_start_date(fmt::format("{:%Y%m%d}", day));
    using td_t = transit_realtime::TripDescriptor; using su_t = transit_realtime::TripUpdate_StopTimeUpdate;
    if (p(g, 25)) {   // an extra trip
      td->set_trip_id(fmt::format("NEW{}", i)); td->set_route_id(fmt::format("R{}", rnd(g, 0, 24))); td->set_schedule_relationship(transit_realtime::TripDescriptor_ScheduleRelationship_NEW);
      auto m = rnd(g, 0, 1500); auto last = -1;
      for (auto s = 0, n = rnd(g, 2, 6); s != n; ++s) {
        auto x = rnd(g, 0, w.n_core_ - 1); if (x == last) x = (x + 1) % w.n_core_; last = x;
        auto* const st = u->add_stop_time_update(); st->set_stop_id(fmt::format("S{}", x)); st->set_stop_sequence(static_cast<unsigned>(s));
        st->mutable_arrival()->set_time(epoch(day, m)); st->mutable_departure()->set_time(epoch(day, m)); m += rnd(g, 1, 60);
      }
      continue;
    }
    td->set_trip_id(fmt::format("T{}_{}", rnd(g, 0, 24), rnd(g, 0, w.style_ == 1 || w.style_ == 4 ? 20 : w.style_ == 2 ? 39 : 3)));
    if (p(g, 18)) { td->set_schedule_relationship(transit_realtime::TripDescriptor_ScheduleRelationship_CANCELED); continue; }
    auto seq = 0;
    for (auto n = rnd(g, 1, 3); n != 0; --n) {
      auto* const st = u->add_stop_time_update(); st->set_stop_sequence(static_cast<unsigned>(seq)); seq += rnd(g, 1, 2);
      if (p(g, 15)) { st->set_schedule_relationship(transit_realtime::TripUpdate_StopTimeUpdate_ScheduleRelationship_SKIPPED); continue; }
      if (p(g, 15)) st->mutable_stop_time_properties()->set_assigned_stop_id(fmt::format("S{}", rnd(g, 0, w.n_core_ - 1)));   // another platform
      auto const d = (p(g, 80) ? rnd(g, -5, 90) : rnd(g, 60, 700)) * 60; st->mutable_arrival()->set_delay(d); st->mutable_departure()->set_delay(d);
    }
  }
  auto const stats = rt::gtfsrt_update_msg(tt, rtt, source_idx_t{0}, "x", msg);
  // lifts out of order: walks of the wheelchair profile that work only at times
  if (p(g, 50)) {
    auto const n = tt.n_locations(); auto const prf = profile_idx_t{2U}; auto out = std::vector<std::vector<td_footpath>>(n), in = out;
    auto has = std::vector<bool>(n); for (auto l = 0U; l != n; ++l) has[l] = p(g, 25);
    for (auto l = location_idx_t{0U}; l != n; ++l) for (auto const& fp : tt.locations_.footpaths_out_[prf][l]) {
      auto const f = to_idx(fp.target()); if (!has[to_idx(l)] && !has[f]) continue;
      auto t = unixtime_t{today - date::days{1}}; auto ok = p(g, 50);
      for (auto x = rnd(g, 1, 4); x != 0; --x) { auto const d = ok ? fp.duration() + duration_t{p(g, 50) ? 0 : rnd(g, 0, 20)} : footpath::kMaxDuration;
        out[to_idx(l)].push_back({fp.target(), t, d}); in[f].push_back({l, t, d}); ok = !ok; t += duration_t{rnd(g, 60, 2000)}; }
    }
    auto const by = [](td_footpath const& a, td_footpath const& b) { return std::tie(a.target_, a.valid_from_) < std::tie(b.target_, b.valid_from_); };
    rtt.td_footpaths_out_[prf].clear(); rtt.td_footpaths_in_[prf].clear();
    // as MOTIS does it: a stop with a changed walk has all its walks here
    for (auto l = location_idx_t{0U}; l != n; ++l) {
      auto const fill = [&](auto& v, auto const& stat, auto& bits) {
        auto& x = v[to_idx(l)];
        if (!x.empty()) for (auto const& fp : stat[prf][l]) if (std::none_of(begin(x), end(x), [&](td_footpath const& y) { return y.target_ == fp.target(); })) x.push_back({fp.target(), unixtime_t{today - date::days{10}}, fp.duration()});
        std::sort(begin(x), end(x), by); bits[prf].set(l, !x.empty());
      };
      fill(out, tt.locations_.footpaths_out_, rtt.has_td_footpaths_out_); fill(in, tt.locations_.footpaths_in_, rtt.has_td_footpaths_in_);
      rtt.td_footpaths_out_[prf].emplace_back(out[to_idx(l)]); rtt.td_footpaths_in_[prf].emplace_back(in[to_idx(l)]);
    }
  }
  rtt.update_lbs(tt);
  info << "updates " << stats.total_entities_success_ << " of " << stats.total_entities_ << "\n";
  return rtt;
}
}  // namespace full

TEST(routing, full) {
  using namespace full;
  auto out = std::ofstream{getenv("OUT")}; auto info = std::ofstream{std::string{getenv("OUT")} + ".info"};
  auto const seed = static_cast<unsigned>(atoi(getenv("SEED")));
  auto const only = getenv("ONLY") == nullptr ? -1 : atoi(getenv("ONLY"));   // one timetable
  for (auto run = 0; run != atoi(getenv("RUNS")); ++run) {
    if (only != -1 && run != only) continue;
    auto g = rng_t{seed * 10007U + static_cast<unsigned>(run)};
    auto w = world{}; make(g, w); auto const& tt = w.tt_; auto const rtt = live(g, w, info);
    auto shared = routing::raptor_state{};
    for (auto i = 0; i != 40; ++i) {
      auto tags = std::set<std::string>{fmt::format("timetable-{}", w.style_)};
      auto const tag = [&](bool const x, char const* t) { if (x) tags.insert(t); return x; };
      auto const core = w.n_core_;
      auto const stop_at = [&](std::string const& id) { return tt.locations_.location_id_to_idx_.at({id, source_idx_t{0}}); };
      auto const loc = [&]() { return stop_at(fmt::format("S{}", rnd(g, 0, core - 1))); };
      auto const station = [&]() { return p(g, 15) ? stop_at(fmt::format("P{}", rnd(g, 0, (core - 1) / 10))) : loc(); };
      auto const kind = rnd(g, 0, 9);   // both ends coordinates (our apps), both stops, or mixed
      auto const start_xy = kind < 7 || kind == 8, dest_xy = kind < 7 || kind == 9;
      tag(start_xy && dest_xy, "places"); tag(!start_xy && !dest_xy, "stop-to-stop"); tag(start_xy != dest_xy, "place-and-stop");
      auto const offsets = [&](bool const xy, char const* many, char const* ride) {
        auto x = std::vector<routing::offset>{};
        if (!xy) { x.emplace_back(station(), 0_minutes, routing::transport_mode_t{}); return x; }
        auto const n = p(g, 70) ? rnd(g, 1, 4) : rnd(g, 4, 9); tag(n > 1, many);
        for (auto o = 0; o != n; ++o) { auto const car = tag(p(g, 15), ride); x.emplace_back(loc(), duration_t{car ? rnd(g, 5, 90) : rnd(g, 0, 20)}, routing::transport_mode_t{car ? 2 : 0}); }
        return x;
      };
      auto const from = unixtime_t{w.base_ + date::days{p(g, 75) ? 7 : rnd(g, -1, 21)}} + rnd(g, 0, 24 * 60) * 1_minutes;
      auto const td = [&](bool const xy, char const* t) {   // on demand, only at times
        auto x = routing::td_offsets_t{}; if (!xy || !p(g, 15)) return x; tag(true, t);
        for (auto n = rnd(g, 1, 2); n != 0; --n) { auto& v = x[loc()]; if (!v.empty()) continue; auto at = from - duration_t{rnd(g, 0, 3000)};
          for (auto k = rnd(g, 1, 5); k != 0; --k) { v.push_back({.valid_from_ = at, .duration_ = duration_t{rnd(g, 3, 60)}, .transport_mode_ = 5}); at += duration_t{rnd(g, 30, 700)};
            v.push_back({.valid_from_ = at, .duration_ = footpath::kMaxDuration, .transport_mode_ = 5}); at += duration_t{rnd(g, 30, 1500)}; } }
        return x;
      };
      auto const dir = tag(p(g, 50), "arrive-by") ? direction::kBackward : direction::kForward; auto const fwd = dir == direction::kForward;
      auto const* const rt = tag(p(g, 70), "live") ? &rtt : nullptr;
      auto q = routing::query{.start_time_ = interval<unixtime_t>{from, from + (p(g, 70) ? rnd(g, 1, 2) * 60 : rnd(g, 1, 48 * 60)) * 1_minutes},
                              .start_match_mode_ = start_xy ? routing::location_match_mode::kIntermodal : p(g, 80) ? routing::location_match_mode::kEquivalent : routing::location_match_mode::kExact,
                              .dest_match_mode_ = dest_xy ? routing::location_match_mode::kIntermodal : p(g, 80) ? routing::location_match_mode::kEquivalent : routing::location_match_mode::kExact,
                              .use_start_footpaths_ = !start_xy, .start_ = offsets(start_xy, "many-starts", "ride-to"), .destination_ = offsets(dest_xy, "many-ends", "ride-from"), .td_start_ = td(start_xy, "bookable-start"), .td_dest_ = td(dest_xy, "bookable-end"),
                              .max_transfers_ = static_cast<std::uint8_t>(p(g, 20) ? rnd(g, 0, 4) : routing::kMaxTransfers),
                              .max_travel_time_ = tag(p(g, 15), "max-time") ? duration_t{rnd(g, 1, 40) * 60} : routing::kMaxTravelTime,
                              .min_connection_count_ = p(g, 15) ? 0U : static_cast<unsigned>(rnd(g, 1, 7))};
      if (start_xy && dest_xy && p(g, 35)) {   // aimed: ride to a, walk to b, ride on to the goal, and b itself is near the goal, but far to walk or drive
        auto const b = loc(); auto const& ws = fwd ? tt.locations_.footpaths_in_[0][b] : tt.locations_.footpaths_out_[0][b];
        auto const on = [&](location_idx_t const l, bool const after) {   // another stop on a line through l
          auto const rs = tt.location_routes_[l]; if (rs.empty()) return location_idx_t::invalid();
          auto const seq = tt.route_location_seq_[rs[static_cast<unsigned>(rnd(g, 0, static_cast<int>(rs.size()) - 1))]]; auto v = std::vector<location_idx_t>{}; auto passed = false;
          for (auto const x : seq) { auto const y = stop{x}.location_idx(); if (y == l) passed = true; else if (passed == after) v.push_back(y); }
          return v.empty() ? location_idx_t::invalid() : v[static_cast<unsigned>(rnd(g, 0, static_cast<int>(v.size()) - 1))];
        };
        if (!ws.empty()) {
          auto const a = ws[static_cast<unsigned>(rnd(g, 0, static_cast<int>(ws.size()) - 1))].target(); auto const goal = on(b, fwd), from_stop = on(a, !fwd);
          if (tag(goal != location_idx_t::invalid() && from_stop != location_idx_t::invalid(), "aimed")) {
            q.destination_ = {routing::offset{b, duration_t{rnd(g, 30, 240)}, routing::transport_mode_t{2}}, routing::offset{goal, duration_t{rnd(g, 0, 10)}, routing::transport_mode_t{0}}};
            q.start_ = {routing::offset{from_stop, duration_t{rnd(g, 0, 10)}, routing::transport_mode_t{0}}};
          }
        }
      }
      if (start_xy && dest_xy && !w.plans_.empty() && p(g, 40)) {
        auto const& pl = w.plans_[static_cast<unsigned>(rnd(g, 0, static_cast<int>(w.plans_.size()) - 1))];
        if (pl.fwd_ == fwd) {
          auto const s = [&](int const x) { return stop_at(fmt::format("S{}", x)); }; tag(true, "planned");
          q.destination_ = {routing::offset{s(pl.far_), duration_t{rnd(g, 5, 400)}, routing::transport_mode_t{2}}, routing::offset{s(pl.near_), duration_t{rnd(g, 0, 10)}, routing::transport_mode_t{0}}};
          q.start_ = {routing::offset{s(pl.one_), duration_t{rnd(g, 0, 10)}, routing::transport_mode_t{0}}}; q.td_start_.clear(); q.td_dest_.clear();
        }
      }
      tag(q.max_transfers_ < 5, "few-changes");
      auto const page = rnd(g, 0, 9); q.extend_interval_later_ = page < 5 || page == 9; q.extend_interval_earlier_ = page >= 5 && page < 9; if (page == 0) { q.extend_interval_later_ = false; } if (page == 4) q.extend_interval_earlier_ = true;
      if (tag(p(g, 15), "one-start")) { q.start_time_ = from; q.extend_interval_earlier_ = q.extend_interval_later_ = false; }
      if (tag(p(g, 15), "wheelchair")) q.prf_idx_ = kWheelchairProfile; else if (tag(p(g, 15), "routed-walks")) q.prf_idx_ = kFootProfile;
      if (tag(p(g, 12), "bike")) q.require_bike_transport_ = true;
      if (tag(p(g, 5), "car")) { q.require_car_transport_ = true; if (p(g, 50)) q.prf_idx_ = kCarProfile; }
      if (tag(p(g, 5), "no-reservation")) q.no_compulsory_reservation_ = true;
      if (tag(p(g, 18), "vehicle-types")) q.allowed_claszes_ = static_cast<routing::clasz_mask_t>(rnd(g, 1, 8191));
      if (tag(p(g, 18), "change-time")) q.transfer_time_settings_ = {.default_ = false, .min_transfer_time_ = duration_t{rnd(g, 0, 15)}, .additional_time_ = duration_t{rnd(g, 0, 10)}, .factor_ = static_cast<float>(rnd(g, 10, 25)) / 10.0F};
      if (tag(p(g, 15), "direct")) { q.fastest_direct_ = duration_t{rnd(g, 10, 400)}; q.fastest_direct_factor_ = p(g, 50) ? 1.0 : 1.5; }
      if (tag(p(g, 5), "slow-direct")) q.slow_direct_ = true;
      if (tag(p(g, 12), "via")) for (auto n = rnd(g, 1, 2); n != 0; --n) q.via_stops_.push_back({station(), duration_t{p(g, 50) ? 0 : rnd(g, 1, 60)}});
      auto const forced = tag(p(g, 15), "forced-range");
      auto fresh = routing::raptor_state{}; auto& as = tag(p(g, 50), "used-memory") ? shared : fresh;
      auto pages = 0;
      auto const ask = [&](routing::query const& x, std::string const& name, bool const later) {
        auto t = tags; auto const pong = !forced && std::holds_alternative<interval<unixtime_t>>(x.start_time_) && fwd == later;   // as MOTIS chooses
        t.insert(pong ? "normal-search" : "range-search"); if (pages != 0) t.insert("page");
        if (getenv("TR") != nullptr) fmt::println(stderr, "=== {} {}{}", run, i, name);
        auto ss = routing::search_state{}; auto res = std::optional<interval<unixtime_t>>{}; auto js = std::string{};
        try {
          auto const r = [&]() { if (pong) { try { return routing::pong_search(tt, rt, ss, as, x, dir, std::nullopt); } catch (std::exception const&) { t.insert("fallback"); } } return routing::raptor_search(tt, rt, ss, as, x, dir, std::nullopt); }();  // as MOTIS does
          js += fmt::format("V {} {}\n", r.interval_.from_.time_since_epoch().count(), r.interval_.to_.time_since_epoch().count()); res = r.interval_;
          auto best = duration_t{0}; auto n = 0;
          for (auto const& j : *r.journeys_) {
            ++n; js += fmt::format("J {} {} {}", j.departure_time().time_since_epoch().count(), j.arrival_time().time_since_epoch().count(), int{j.transfers_});
            auto rode = false, walked = false; auto walk_to = location_idx_t::invalid(), walk_from = walk_to;
            for (auto const& l : j.legs_) {
              js += fmt::format(" | {}>{} {}-{}", to_idx(l.from_), to_idx(l.to_), l.dep_time_.time_since_epoch().count(), l.arr_time_.time_since_epoch().count());
              if (auto const* const ree = std::get_if<routing::journey::run_enter_exit>(&l.uses_); ree != nullptr) {
                // the second bug: that walk begins or ends at a stop near the place the search looks for
                if (walked) { t.insert("walk-then-board"); for (auto const& o : x.destination_) if (dest_xy && o.target_ == (fwd ? walk_to : walk_from)) t.insert("walk-then-board-near-goal"); }
                rode = true; walked = false;
                if (ree->r_.is_rt()) t.insert(ree->r_.is_scheduled() ? "rides-a-changed-trip" : "rides-an-extra-trip");
              } else if (rode && l.from_ != l.to_ && to_idx(l.to_) >= special_stations_names.size()) { walked = true; walk_to = l.to_; walk_from = l.from_; }
            }
            js += "\n"; auto const d = j.arrival_time() - j.departure_time(); if (d > 24_hours) t.insert("over-a-day"); if (n > 1 && d != best) t.insert("several"); best = d;
            if (j.transfers_ > 2) t.insert("3-changes");
          }
          for (auto const& a : *r.journeys_) for (auto const& b : *r.journeys_) if (a.departure_time() <= b.departure_time() && a.transfers_ < b.transfers_ && a.arrival_time() > b.arrival_time() + 2_hours) t.insert("slower-with-fewer-changes");
          if (n == 0) t.insert("nothing-found");
        } catch (std::exception const& e) { js += fmt::format("ERR {}\n", std::string_view{e.what()}.substr(0, 60)); t.insert("error"); }
        if (getenv("PROBE") != nullptr && name + "/" + std::to_string(i) == getenv("PROBE")) {   // the same question for single start times
          for (auto m = atoi(getenv("M0")); m <= atoi(getenv("M1")); ++m) for (auto const how : {0, 1}) {
            auto y = x; y.start_time_ = unixtime_t{i32_minutes{m}}; y.extend_interval_later_ = y.extend_interval_earlier_ = false; auto s3 = routing::search_state{}; auto a3 = routing::raptor_state{};
            auto const r = how == 0 ? routing::raptor_search(tt, rt, s3, a3, y, dir, std::nullopt) : fwd ? judge<direction::kForward>(tt, rt, s3, a3, y) : judge<direction::kBackward>(tt, rt, s3, a3, y);
            for (auto const& j : *r.journeys_) { fmt::print(stderr, "PROBE {} {} dep {} arr {} changes {}", m, how == 0 ? "search " : "referee", j.departure_time().time_since_epoch().count(), j.arrival_time().time_since_epoch().count(), int{j.transfers_});
              for (auto const& l : j.legs_) { fmt::print(stderr, " | {}>{} {}-{}", to_idx(l.from_), to_idx(l.to_), l.dep_time_.time_since_epoch().count(), l.arr_time_.time_since_epoch().count()); if (auto const* const e = std::get_if<routing::journey::run_enter_exit>(&l.uses_); e != nullptr) fmt::print(stderr, " {}{} stops {}-{}", e->r_.is_rt() ? "live" : "t", e->r_.is_rt() ? to_idx(e->r_.rt_) : to_idx(e->r_.t_.t_idx_), e->stop_range_.from_, e->stop_range_.to_); }
              fmt::println(stderr, ""); }
          }
          fmt::println(stderr, "walk settings default {} min {} add {} factor {} match {} {}", x.transfer_time_settings_.default_, x.transfer_time_settings_.min_transfer_time_, x.transfer_time_settings_.additional_time_, x.transfer_time_settings_.factor_, static_cast<int>(x.start_match_mode_), static_cast<int>(x.dest_match_mode_));
          for (auto const& o : x.start_) fmt::println(stderr, "from {} {}", to_idx(o.target_), o.duration_); for (auto const& o : x.destination_) fmt::println(stderr, "to {} {}", to_idx(o.target_), o.duration_);
          for (auto l = location_idx_t{9U}; l != tt.n_locations(); ++l) { fmt::print(stderr, "loc {} {} transfer {} in", to_idx(l), tt.locations_.ids_[l].view(), tt.locations_.transfer_time_[l]); for (auto const& f : tt.locations_.footpaths_in_[0][l]) fmt::print(stderr, " {}:{}", to_idx(f.target()), f.duration()); fmt::print(stderr, " eq"); for (auto const& f : tt.locations_.equivalences_[l]) fmt::print(stderr, " {}", to_idx(f)); fmt::println(stderr, ""); }
        }
        auto ref = std::string{};
        if (getenv("REF") != nullptr) {
          auto s2 = routing::search_state{}; auto a2 = routing::raptor_state{};
          try {
            auto const r = fwd ? judge<direction::kForward>(tt, rt, s2, a2, x) : judge<direction::kBackward>(tt, rt, s2, a2, x);
            ref += fmt::format("RV {} {}\n", r.interval_.from_.time_since_epoch().count(), r.interval_.to_.time_since_epoch().count());
            for (auto const& j : *r.journeys_) ref += fmt::format("RJ {} {} {}\n", j.departure_time().time_since_epoch().count(), j.arrival_time().time_since_epoch().count(), int{j.transfers_});
          } catch (std::exception const& e) { ref += fmt::format("RERR {}\n", std::string_view{e.what()}.substr(0, 60)); }
        }
        out << "Q " << run << " " << i << name << (fwd ? " fwd" : " bwd") << "\n" << js << ref << "C"; for (auto const& y : t) out << " " << y; out << "\n";
        ++pages; return res;
      };
      auto const r = ask(q, "", q.extend_interval_later_ || (!q.extend_interval_earlier_ && fwd));
      if (r.has_value() && std::holds_alternative<interval<unixtime_t>>(q.start_time_) && p(g, 40)) {   // the app's buttons
        auto a = *r, b = *r; auto x = q;
        x.start_time_ = interval<unixtime_t>{a.to_, a.to_ + 2_hours}; x.extend_interval_later_ = true; x.extend_interval_earlier_ = false; ask(x, "+", true);
        x.start_time_ = interval<unixtime_t>{b.from_ - 2_hours, b.from_}; x.extend_interval_later_ = false; x.extend_interval_earlier_ = true;
        if (auto const e = ask(x, "-", false); e.has_value()) { x.start_time_ = interval<unixtime_t>{e->from_ - 2_hours, e->from_}; ask(x, "--", false); }
      }
    }
  }
}
