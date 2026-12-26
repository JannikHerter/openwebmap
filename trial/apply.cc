// apply TT DAY DIR OUT: the live copies of DIR on the timetable, one line per changed vehicle
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>
#include <vector>
#include "cista/mmap.h"
#include "cista/serialization.h"
#include "date/date.h"
#include "nigiri/rt/create_rt_timetable.h"
#include "nigiri/rt/frun.h"
#include "nigiri/rt/gtfsrt_update.h"
#include "nigiri/rt/rt_timetable.h"
#include "nigiri/timetable.h"
using namespace nigiri;
int main(int, char** v) {
  auto const fd = open(v[1], O_RDONLY); auto const len = static_cast<std::size_t>(lseek(fd, 0, SEEK_END));
  auto* p = static_cast<std::uint8_t*>(mmap(nullptr, len, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0));
  auto& tt = *cista::deserialize<timetable, cista::kDefaultMode>(p, p + len); tt.resolve();
  auto const day = date::sys_days{date::year{2026} / 12 / std::stoi(v[2])};
  // MOTIS numbers the feeds in the order of their tags
  auto tags = std::vector<std::string>{}; { auto in = std::ifstream{v[5]}; auto l = std::string{}; while (std::getline(in, l)) tags.push_back(l); } std::sort(tags.begin(), tags.end());
  auto src = std::map<std::string, source_idx_t>{}; for (auto i = 0U; i != tags.size(); ++i) src[tags[i]] = source_idx_t{static_cast<cista::base_t<source_idx_t>>(i)};
  printf("%zu tags, %zu sources; timetable from %s\n", tags.size(), static_cast<std::size_t>(tt.n_sources()), date::format("%F", tt.internal_interval_days().from_).c_str());
  struct feed { std::string tag, data; source_idx_t s; }; auto fs = std::vector<feed>{}; auto paths = std::vector<std::filesystem::path>{};
  for (auto const& e : std::filesystem::directory_iterator{v[3]}) paths.push_back(e.path());
  std::sort(paths.begin(), paths.end());
  for (auto const& f : paths) { auto id = f.filename().string(); id = id.substr(0, id.find('.')); auto const tag = id.substr(0, id.rfind('-')); auto const it = src.find(tag);
    if (it == src.end()) { printf("no source for %s\n", id.c_str()); continue; }
    auto b = std::ifstream{f, std::ios::binary}; fs.push_back({id, std::string{std::istreambuf_iterator<char>(b), {}}, it->second}); }
  auto rtt = rt::create_rt_timetable(tt, day); auto o = std::ofstream{v[4]};
  for (auto round = 0; round != 3; ++round) { auto const t0 = std::chrono::steady_clock::now(); auto x = rt::create_rt_timetable(tt, day);
    for (auto const& f : fs) { auto const st = rt::gtfsrt_update_buf(tt, x, f.s, f.tag, f.data); if (round == 0) o << "F\t" << f.tag << "\t" << st.total_entities_ << "\t" << st.total_entities_success_ << "\t" << st.total_entities_fail_ << "\t" << st.trip_resolve_error_ << "\n"; }
    printf("round %d: %.0f ms, %zu feeds, %u changed trips\n", round, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(), fs.size(), x.n_rt_transports()); rtt = std::move(x); }
  auto const name = [&](trip_idx_t const t) { auto const i = tt.trip_ids_[t][0]; return tags.at(to_idx(tt.trip_id_src_[i])) + "\t" + std::string{tt.trip_id_strings_[i].view()}; };
  for (auto t = rt_transport_idx_t{0U}; t != rtt.n_rt_transports(); ++t) { auto const fr = rt::frun::from_rt(tt, &rtt, t); if (!fr.is_scheduled()) { o << "A\t" << to_idx(t) << "\n"; continue; }
    auto lo = 1e9, hi = -1e9, first = 0., last = 0.; auto any = false;
    for (auto i = stop_idx_t{0U}; i != fr.size(); ++i) for (auto const ev : {event_type::kArr, event_type::kDep}) if (ev == event_type::kArr ? i != 0U : i + 1U != fr.size()) { auto const d = static_cast<double>((fr[i].time(ev) - fr[i].scheduled_time(ev)).count()); if (!any) first = d; any = true; last = d; lo = std::min(lo, d); hi = std::max(hi, d); }
    o << "T\t" << name(fr.trip_idx()) << "\t" << fr[0].scheduled_time(event_type::kDep).time_since_epoch().count() << "\t" << fr[static_cast<stop_idx_t>(fr.size() - 1)].scheduled_time(event_type::kArr).time_since_epoch().count() << "\t" << (fr.is_cancelled() ? "x" : "-") << "\t" << first << "\t" << last << "\t" << lo << "\t" << hi << "\n"; }
  for (auto t = transport_idx_t{0U}; t != tt.next_transport_idx(); ++t) for (auto d = -2; d <= 2; ++d) { auto const di = tt.day_idx(day) + d; if (tt.is_transport_active(t, day_idx_t{di}) && !rtt.is_transport_active(t, day_idx_t{di}) && !rtt.static_trip_lookup_.contains(transport{t, day_idx_t{di}}))
      o << "C\t" << name(tt.merged_trips_[tt.transport_to_trip_section_[t].front()].front()) << "\t" << tt.event_time({t, day_idx_t{di}}, 0U, event_type::kDep).time_since_epoch().count() << "\n"; }
  o.close(); _exit(0);
}
