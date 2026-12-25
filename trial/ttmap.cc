// Bytes of every big array of a tt.bin and, with `res`, how much of each is in the page cache.
#include <sys/mman.h>
#include <algorithm>
#include <cstdio>
#include <map>
#include <string>
#include <vector>
#include "cista/mmap.h"
#include "cista/io.h"
#include "cista/serialization.h"
#include "nigiri/timetable.h"
using namespace nigiri;
char const* base; std::size_t len;
struct ent { std::size_t bytes = 0, resident = 0; };
std::map<std::string, ent> out;
std::vector<unsigned char> core;
void add(std::string const& n, void const* p, std::size_t b) {
  auto const o = static_cast<std::size_t>(static_cast<char const*>(p) - base);
  auto& e = out[n]; if (b == 0 || o >= len) return;
  e.bytes += b;
  if (!core.empty()) for (auto i = o / 4096; i <= (o + b - 1) / 4096; ++i) {
    auto const a = std::max(o, i * 4096), z = std::min(o + b, (i + 1) * 4096);
    if (core[i] & 1) e.resident += z - a; }
}
template <typename V> void vec(std::string const& n, V const& v) { if (v.size()) add(n, &*v.begin(), v.size() * sizeof(*v.begin())); }
template <typename V> void vv(std::string const& n, V const& v) { vec(n, v.data_); vec(n + ".idx", v.bucket_starts_); }
template <typename V> void mm(std::string const& n, V const& v) { vec(n, v.data_); vec(n + ".idx", v.index_); }
int main(int argc, char** argv) {
  auto m = cista::mmap{argv[1], cista::mmap::protection::READ};
  base = reinterpret_cast<char const*>(m.data()); len = m.size();
  if (argc > 2) { core.resize(len / 4096 + 1); auto* f = fopen(argv[2], "rb"); if (!f || fread(core.data(), 1, core.size(), f) == 0) { puts("no page map"); return 1; } fclose(f); }
  // private copy-on-write mapping for the pointers; offsets are relative to it
  auto fd = open(argv[1], O_RDONLY);
  auto* p = static_cast<std::uint8_t*>(mmap(nullptr, len, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0));
  base = reinterpret_cast<char const*>(p);
  auto const& t = *cista::deserialize<timetable, cista::mode::WITH_STATIC_VERSION | cista::mode::SKIP_INTEGRITY | cista::mode::UNCHECKED>(p, p + len);
#define V(x) vec(#x, t.x);
#define W(x) vv(#x, t.x);
#define M(x) mm(#x, t.x);

  V(locations_.names_) W(locations_.ids_) V(locations_.coordinates_) V(locations_.descriptions_) V(locations_.parents_)
  M(locations_.equivalences_) M(locations_.children_) M(locations_.preprocessing_footpaths_out_) M(locations_.preprocessing_footpaths_in_)
  for (auto i = 0U; i != kNProfiles; ++i) { vv("footpaths_out" + std::to_string(i), t.locations_.footpaths_out_[i]); vv("footpaths_in" + std::to_string(i), t.locations_.footpaths_in_[i]);
    vv("fwd_lb" + std::to_string(i), t.fwd_search_lb_graph_[i]); vv("bwd_lb" + std::to_string(i), t.bwd_search_lb_graph_[i]); }
  V(trip_id_to_idx_) M(trip_ids_) W(trip_id_strings_) V(trip_id_src_) V(trip_train_nr_) V(trip_route_id_)
  vec("trip_transport_ranges_", t.trip_transport_ranges_.paged_.data_); vec("trip_transport_ranges_.idx", t.trip_transport_ranges_.idx_);
  W(trip_stop_seq_numbers_) M(trip_debug_) V(trip_short_names_) V(trip_display_names_)
  V(route_transport_ranges_) W(route_location_seq_) V(route_clasz_) W(route_section_clasz_)
  for (auto const& f : t.route_flags_per_section_) vv("route_flags_per_section_", f);
  W(location_routes_) 
#ifdef OLD
  V(route_stop_time_ranges_)
#else
  V(route_stop_columns_) V(more_stop_columns_)
#endif
  V(route_stop_times_) V(transport_first_dep_offset_) V(initial_day_offset_)
  V(transport_traffic_days_) V(route_traffic_days_) V(bitfields_) V(transport_route_) W(transport_to_trip_section_) W(merged_trips_)
  W(transport_section_attributes_) W(transport_section_providers_) W(transport_section_directions_)
  vec("translations_.chars", t.translations_.data_); vec("strings_", t.strings_.strings_.data_);
  auto sum = std::size_t{0};
  std::vector<std::pair<std::size_t, std::string>> v;
  for (auto const& [n, e] : out) { sum += e.bytes; v.emplace_back(e.bytes, n); }
  std::sort(v.rbegin(), v.rend());
  for (auto const& [b, n] : v) if (b > 1000000) printf("%9.1f MB %9.1f MB resident  %s\n", b / 1e6, out[n].resident / 1e6, n.c_str());
  printf("%9.1f MB accounted of %.1f; locations=%u routes=%u transports=%zu trips=%u bitfields=%zu stop_times=%zu\n", sum / 1e6, len / 1e6, t.n_locations(), t.n_routes(), (std::size_t)t.transport_route_.size(), t.n_trips(), (std::size_t)t.bitfields_.size(), (std::size_t)t.route_stop_times_.size());
}
