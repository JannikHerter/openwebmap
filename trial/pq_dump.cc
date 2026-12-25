#include "gtest/gtest.h"

#include <algorithm>
#include <numeric>
#include <random>
#include <set>
#include <tuple>
#include <vector>

#include "fmt/format.h"
#include "fmt/ranges.h"

#include "nigiri/loader/dir.h"
#include "nigiri/loader/gtfs/load_timetable.h"
#include "nigiri/loader/init_finish.h"
#include "nigiri/routing/raptor/pong.h"
#include "nigiri/routing/raptor_search.h"
#include "nigiri/rt/create_rt_timetable.h"
#include "nigiri/special_stations.h"
#include "nigiri/timetable.h"

using namespace date;
using namespace nigiri;
using namespace nigiri::loader;
using namespace nigiri::loader::gtfs;

namespace {

constexpr auto const kStops = 30;

// Few trips on few days: some connections take a day or more, and the one with
// the fewest changes is often much slower than the fastest. Or busy: slow and
// fast lines between the same few stops, all day long.
timetable random_timetable(std::mt19937& gen, bool const busy) {
  auto const rnd = [&](int const from, int const to) {
    return std::uniform_int_distribution<int>{from, to}(gen);
  };

  auto stops = std::string{};
  auto lat = 0.0, lon = 0.0; auto const walks = getenv("STOPS") != nullptr; auto transfers = std::string{};
  for (auto i = 0; i != kStops; ++i) {
    // Every third one is a few minutes on foot from the one before.
    if (i % 3 == 2) {
      lat += 0.002;
    } else {
      lat = 48.0 + rnd(0, 1000) / 500.0;
      lon = 8.0 + rnd(0, 1000) / 500.0;
    }
    stops += fmt::format("S{0},S{0},{1:.5f},{2:.5f}\n", i, lat, lon);
    if (walks && i % 3 == 2) { auto const w = rnd(2, 40) * 60; transfers += fmt::format("S{0},S{1},2,{2}\nS{1},S{0},2,{2}\n", i - 1, i, w); }
  }

  if (getenv("WALKS") != nullptr && atoi(getenv("WALKS")) == 2) {   // one way, also from a stop to itself
    for (auto i = 0; i != kStops; ++i) { auto const b = rnd(0, busy ? 7 : kStops - 1); transfers += fmt::format("S{},S{},2,{}\n", i, b, rnd(2, 40) * 60); }
  } else if (getenv("WALKS") != nullptr) {
    for (auto i = 0; i != 25; ++i) {
      auto const a = rnd(0, busy && i % 2 == 0 ? 7 : kStops - 1), b = rnd(0, busy && i % 2 == 0 ? 7 : kStops - 1);
      if (a != b) { auto const w = rnd(2, 40) * 60; transfers += fmt::format("S{0},S{1},2,{2}\nS{1},S{0},2,{2}\n", a, b, w); }
    }
  }

  auto calendar = std::string{}, routes = std::string{}, trips = std::string{},
       stop_times = std::string{};
  for (auto r = 0; r != 25; ++r) {
    calendar += fmt::format("C{},", r);
    for (auto day = 0; day != 7; ++day) {
      calendar += busy || rnd(0, 2) == 0 ? "1," : "0,";
    }
    calendar += "20260601,20260621\n";
    routes += fmt::format("R{0},DTA,R{0},,{1}\n", r, rnd(0, 3));

    auto seq = std::vector<int>(busy ? 8 : kStops);
    std::iota(begin(seq), end(seq), 0);
    std::shuffle(begin(seq), end(seq), gen);
    seq.resize(static_cast<std::size_t>(rnd(2, 6)));
    auto const slowest = busy && r % 2 == 0 ? 30 : busy ? 300 : 120;
    for (auto t = 0, n = busy ? rnd(5, 21) : rnd(1, 4); t != n; ++t) {
      trips += fmt::format("R{0},C{0},T{0}_{1}\n", r, t);
      auto time = rnd(0, 24 * 60 - 1);
      for (auto s = 0U; s != seq.size(); ++s) {
        stop_times += fmt::format(
            "T{0}_{1},{2:02}:{3:02}:00,{2:02}:{3:02}:00,"
            "S{4},{5}\n",
            r, t, time / 60, time % 60, seq[s], s);
        time += rnd(slowest / 24, slowest);
      }
    }
  }

  auto tt = timetable{};
  tt.date_range_ = {sys_days{2026_y / June / 1}, sys_days{2026_y / June / 21}};
  register_special_stations(tt);
  load_timetable(
      {}, source_idx_t{0},
      mem_dir::read(fmt::format(
          "# agency.txt\nagency_id,agency_name,agency_url,agency_timezone\n"
          "DTA,DTA,,Etc/UTC\n\n"
          "# stops.txt\nstop_id,stop_name,stop_lat,stop_lon\n{}\n# transfers.txt\nfrom_stop_id,to_stop_id,transfer_type,min_transfer_time\n{}\n"
          "# calendar.txt\nservice_id,monday,tuesday,wednesday,thursday,"
          "friday,saturday,sunday,start_date,end_date\n{}\n"
          "# routes.txt\nroute_id,agency_id,route_short_name,"
          "route_long_name,route_type\n{}\n"
          "# trips.txt\nroute_id,service_id,trip_id\n{}\n"
          "# stop_times.txt\ntrip_id,arrival_time,departure_time,stop_id,"
          "stop_sequence\n{}\n",
          stops, transfers, calendar, routes, trips, stop_times)),
      tt);
  finalize(tt);
  return tt;
}

}  // namespace


#include <cstdlib>
#include <fstream>
#include "gtfsrt/gtfs-realtime.pb.h"
#include "nigiri/rt/gtfsrt_update.h"
TEST(routing, dump) {
  auto const seed = static_cast<unsigned>(atoi(getenv("SEED")));
  auto gen = std::mt19937{seed};
  auto const rnd = [&](int const from, int const to) { return std::uniform_int_distribution<int>{from, to}(gen); };
  auto out = std::ofstream{getenv("OUT")};
  auto upd = 0;
  for (auto run = 0; run != atoi(getenv("RUNS")); ++run) {
    auto const busy = run % 3 != 0;
    auto const tt = random_timetable(gen, busy);
    auto rtt = rt::create_rt_timetable(tt, sys_days{2026_y / June / date::day{static_cast<unsigned>(rnd(0, 2) == 0 ? rnd(5, 12) : 8)}});
    auto msg = transit_realtime::FeedMessage{};
    msg.mutable_header()->set_gtfs_realtime_version("2.0");
    msg.mutable_header()->set_incrementality(transit_realtime::FeedHeader_Incrementality_FULL_DATASET);
    msg.mutable_header()->set_timestamp(1780876800ULL);
    for (auto i = 0; i != 60; ++i) {
      auto* const e = msg.add_entity(); e->set_id(fmt::format("{}", i));
      auto* const td = e->mutable_trip_update()->mutable_trip();
      td->set_trip_id(fmt::format("T{}_{}", rnd(0, 24), rnd(0, busy ? 20 : 3)));
      td->set_start_date(fmt::format("202606{:02}", rnd(8, 9)));
      if (rnd(0, 4) == 0) { td->set_schedule_relationship(transit_realtime::TripDescriptor_ScheduleRelationship_CANCELED); continue; }
      auto* const st = e->mutable_trip_update()->add_stop_time_update();
      st->set_stop_sequence(static_cast<unsigned>(rnd(0, 1)));
      auto const d = rnd(-5, 90) * 60;
      if (rnd(0, 5) == 0) { st->set_schedule_relationship(transit_realtime::TripUpdate_StopTimeUpdate_ScheduleRelationship_SKIPPED); }
      else { st->mutable_arrival()->set_delay(d); st->mutable_departure()->set_delay(d); }
    }
    auto const stats = rt::gtfsrt_update_msg(tt, rtt, source_idx_t{0}, "x", msg);
    upd += static_cast<int>(stats.total_entities_success_);
    for (auto i = 0; i != 40; ++i) {
      auto const intermodal = getenv("STOPS") != nullptr ? rnd(0, 4) == 0 : rnd(0, 4) != 0;
      auto const loc = [&]() { return tt.locations_.location_id_to_idx_.at({fmt::format("S{}", rnd(0, busy ? 7 : kStops - 1)), source_idx_t{0}}); };
      auto const from = unixtime_t{sys_days{2026_y / June / date::day{static_cast<unsigned>(rnd(0, 4) == 0 ? rnd(17, 21) : 8)}} + rnd(0, 24 * 60) * 1_minutes};
      auto const offsets = [&]() {
        auto x = std::vector<routing::offset>{};
        for (auto o = 0, n = intermodal ? rnd(1, 3) : 1; o != n; ++o) x.emplace_back(loc(), duration_t{intermodal ? rnd(0, 20) : 0}, routing::transport_mode_t{});
        return x;
      };
      auto const td = [&]() {   // a bus on demand: from 6 to 20 o'clock
        auto x = routing::td_offsets_t{};
        if (intermodal && rnd(0, 5) == 0) {
          auto& v = x[loc()];
          for (auto day = 6; day != 15; ++day) {
            auto const d = sys_days{2026_y / June / date::day{static_cast<unsigned>(day)}};
            v.push_back({.valid_from_ = unixtime_t{d + 6_hours}, .duration_ = duration_t{rnd(5, 40)}, .transport_mode_ = 0});
            v.push_back({.valid_from_ = unixtime_t{d + 20_hours}, .duration_ = footpath::kMaxDuration, .transport_mode_ = 0});
          }
        }
        return x;
      };
      auto const dir = rnd(0, 1) == 0 ? direction::kForward : direction::kBackward;
      auto const paging = rnd(0, 3);   // 0: as is, 1: later, 2: earlier, 3: both ways
      auto const hours = rnd(0, 2) == 0 ? rnd(2, 48) : 1;
      auto const mode = intermodal ? routing::location_match_mode::kIntermodal : routing::location_match_mode::kEquivalent;
      auto q = routing::query{.start_time_ = interval<unixtime_t>{from, from + hours * 1_hours}, .start_match_mode_ = mode, .dest_match_mode_ = mode,
                              .use_start_footpaths_ = !intermodal, .start_ = offsets(), .destination_ = offsets(), .td_start_ = td(), .td_dest_ = td(),
                              .max_transfers_ = static_cast<std::uint8_t>(rnd(0, 3) == 0 ? rnd(0, 3) : routing::kMaxTransfers),
                              .max_travel_time_ = rnd(0, 4) == 0 ? duration_t{rnd(1, 30) * 60} : routing::kMaxTravelTime,
                              .min_connection_count_ = rnd(0, 2) == 0 ? 0U : static_cast<unsigned>(rnd(1, 8)),
                              .extend_interval_earlier_ = paging >= 2, .extend_interval_later_ = paging % 2 == 1};
      if (getenv("ONTRIP") != nullptr && i % 3 == 0) q.start_time_ = from;
      if (rnd(0, 5) == 0) q.fastest_direct_ = duration_t{rnd(30, 300)};
      if (rnd(0, 5) == 0) q.transfer_time_settings_ = {.default_ = false, .min_transfer_time_ = duration_t{rnd(2, 15)}, .factor_ = 1.5F};
      if (rnd(0, 4) == 0) q.allowed_claszes_ = static_cast<routing::clasz_mask_t>(rnd(1, 4095));
      auto ss = routing::search_state{}; auto as = routing::raptor_state{};
      out << "Q " << run << " " << i << (dir == direction::kForward ? " fwd" : " bwd") << " paging " << paging << " min " << q.min_connection_count_ << " tr " << int{q.max_transfers_} << " max " << q.max_travel_time_.count() << " td " << q.td_start_.size() << q.td_dest_.size() << "\n";
      try {
        auto const r = getenv("RANGE") != nullptr ? routing::raptor_search(tt, i % 4 == 0 ? nullptr : &rtt, ss, as, q, dir, std::nullopt) : routing::pong_search(tt, i % 4 == 0 ? nullptr : &rtt, ss, as, q, dir, std::nullopt);
        out << "V " << r.interval_.from_.time_since_epoch().count() << " " << r.interval_.to_.time_since_epoch().count() << "\n";
        for (auto const& j : *r.journeys_) {
          out << "J " << j.departure_time().time_since_epoch().count() << " " << j.arrival_time().time_since_epoch().count() << " " << int{j.transfers_};
          for (auto const& l : j.legs_) out << " | " << to_idx(l.from_) << ">" << to_idx(l.to_) << " " << l.dep_time_.time_since_epoch().count() << "-" << l.arr_time_.time_since_epoch().count();
          out << "\n";
        }
      } catch (std::exception const& e) { out << "ERR " << std::string_view{e.what()}.substr(0, 60) << "\n"; }
    }
  }
  std::cerr << "realtime updates applied: " << upd << "\n";
}

// the questions of nigiri's test quick_search_finds_the_same: every answer, or the error
TEST(routing, unit) {
  auto gen = std::mt19937{static_cast<unsigned>(atoi(getenv("SEED")))};
  auto const rnd = [&](int const from, int const to) { return std::uniform_int_distribution<int>{from, to}(gen); };
  auto out = std::ofstream{getenv("OUT")};
  for (auto run = 0; run != atoi(getenv("RUNS")); ++run) {
    auto const busy = run % 2 == 0;
    auto const tt = random_timetable(gen, busy);
    auto const rtt = rt::create_rt_timetable(tt, sys_days{2026_y / June / 8});
    for (auto i = 0; i != 25; ++i) {
      auto const intermodal = i % 5 != 0;
      auto const offsets = [&]() {
        auto x = std::vector<routing::offset>{};
        for (auto o = 0, n = intermodal ? rnd(1, 3) : 1; o != n; ++o) x.emplace_back(tt.locations_.location_id_to_idx_.at({fmt::format("S{}", rnd(0, busy ? 7 : kStops - 1)), source_idx_t{0}}), duration_t{intermodal ? rnd(0, 20) : 0}, routing::transport_mode_t{});
        return x;
      };
      auto const from = unixtime_t{sys_days{2026_y / June / 8} + rnd(0, 24 * 60) * 1_minutes};
      auto const window = interval<unixtime_t>{from, from + rnd(1, 48) * 1_hours};
      auto const mode = intermodal ? routing::location_match_mode::kIntermodal : routing::location_match_mode::kEquivalent;
      auto const q = routing::query{.start_time_ = window, .start_match_mode_ = mode, .dest_match_mode_ = mode, .use_start_footpaths_ = !intermodal, .start_ = offsets(), .destination_ = offsets()};
      auto const dir = i % 2 == 0 ? direction::kForward : direction::kBackward;
      auto ss = routing::search_state{}; auto as = routing::raptor_state{};
      out << "Q " << run << " " << i << (dir == direction::kForward ? " fwd" : " bwd") << (intermodal ? " offsets" : " stops") << "\n";
      try {
        auto const r = routing::pong_search(tt, i % 3 == 0 ? nullptr : &rtt, ss, as, q, dir, std::nullopt);
        for (auto const& j : *r.journeys_) out << "J " << j.departure_time().time_since_epoch().count() << " " << j.arrival_time().time_since_epoch().count() << " " << int{j.transfers_} << "\n";
      } catch (std::exception const& e) { out << "ERR " << std::string_view{e.what()}.substr(0, 60) << "\n"; }
    }
  }
}
