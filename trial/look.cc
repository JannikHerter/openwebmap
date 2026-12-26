// look TT [SRC ID]…: how the trips of a feed can be found in a tt.bin
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <cstdio>
#include <string>
#include <vector>
#include "cista/mmap.h"
#include "cista/serialization.h"
#include "date/date.h"
#include "nigiri/timetable.h"
using namespace nigiri;
int main(int n, char** v) {
  auto const fd = open(v[1], O_RDONLY); auto const len = static_cast<std::size_t>(lseek(fd, 0, SEEK_END));
  auto* p = static_cast<std::uint8_t*>(mmap(nullptr, len, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0));
  auto& tt = *cista::deserialize<timetable, cista::kDefaultMode>(p, p + len); tt.resolve();
  printf("days %s to %s, external %s to %s\n", date::format("%F", tt.internal_interval_days().from_).c_str(), date::format("%F", tt.internal_interval_days().to_).c_str(), date::format("%F", tt.external_interval().from_).c_str(), date::format("%F", tt.external_interval().to_).c_str());
  auto const& ix = tt.trip_id_to_idx_;
  printf("%zu ids in the lookup, %zu strings, %zu sources of strings, %u trips\n", std::size_t{ix.size()}, std::size_t{tt.trip_id_strings_.size()}, std::size_t{tt.trip_id_src_.size()}, static_cast<unsigned>(tt.trip_transport_ranges_.size()));
  auto per = std::vector<unsigned>(tt.n_sources()), wrong = per, first = per, none = per; auto jumps = 0U;
  for (auto i = 0U; i != ix.size(); ++i) { auto const s = static_cast<unsigned>(to_idx(tt.trip_id_src_[ix[i].first])); if (s >= per.size()) { printf("source %u?\n", s); break; } if (per[s]++ == 0U) first[s] = i; if (tt.trip_transport_ranges_[ix[i].second].empty()) ++none[s];
    if (i) { auto const q = static_cast<unsigned>(to_idx(tt.trip_id_src_[ix[i - 1U].first])); if (q > s) ++jumps; if (q == s && tt.trip_id_strings_[ix[i - 1U].first].view() > tt.trip_id_strings_[ix[i].first].view()) ++wrong[s]; } }
  printf("order of the sources broken %u times\n", jumps);
  for (auto s = 0U; s != per.size(); ++s) printf("S %u ids %u from %u, out of order %u, without a vehicle %u\n", s, per[s], first[s], wrong[s], none[s]);
  for (auto a = 2; a + 1 < n; a += 2) { auto const s = std::stoul(v[a]); auto const id = std::string_view{v[a + 1]}; auto hits = 0;
    for (auto i = 0U; i != ix.size(); ++i) if (tt.trip_id_strings_[ix[i].first].view() == id) { ++hits; auto const t = ix[i].second; printf("%s at %u, source %u (asked %lu), trip %u:", v[a + 1], i, static_cast<unsigned>(to_idx(tt.trip_id_src_[ix[i].first])), s, static_cast<unsigned>(to_idx(t)));
      for (auto const& [x, r] : tt.trip_transport_ranges_[t]) { printf(" vehicle %u days", static_cast<unsigned>(to_idx(x))); auto c = 0; for (auto d = 0U; d != 70U; ++d) if (tt.is_transport_active(x, day_idx_t{d}) && c++ < 12) printf(" %u", d); auto const [o, z] = tt.transport_first_dep_offset_[x].to_offset(); printf(" (offset %d, zone %d)", static_cast<int>(o.count()), static_cast<int>(z.count())); } printf("\n"); }
    if (!hits) printf("%s: not there\n", v[a + 1]); }
  _exit(0);
}
