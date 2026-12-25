// convert OLD NEW: a tt.bin of the image before "equal arrival columns once" as one of the image after it.
// Everything but the stop times is moved over as it is, so vehicle and line numbers stay the same.
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <cstdio>
#include "cista/mmap.h"
#include "cista/reflection/for_each_field.h"
#include "cista/serialization.h"
#include "old_timetable.h"
using nigiri::route_idx_t, nigiri::stop_idx_t, nigiri::event_type;
int main(int, char** v) {
  auto const fd = open(v[1], O_RDONLY); auto const len = static_cast<std::size_t>(lseek(fd, 0, SEEK_END));
  auto* p = static_cast<std::uint8_t*>(mmap(nullptr, len, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0));
  auto& o = *cista::deserialize<nigiri::old::timetable, cista::mode::WITH_STATIC_VERSION | cista::mode::SKIP_INTEGRITY | cista::mode::UNCHECKED>(p, p + len);
  static nigiri::timetable n;
  static_assert(sizeof(o.locations_) == sizeof(n.locations_) && sizeof(o.route_ids_) == sizeof(n.route_ids_) && sizeof(o.ticketing_links_) == sizeof(n.ticketing_links_));
  auto olds = cista::to_tuple(o); auto news = cista::to_tuple(n);
  constexpr auto kOld = std::tuple_size_v<decltype(olds)>, kNew = std::tuple_size_v<decltype(news)>; static_assert(kNew == kOld + 1);
  // the member that went (route_stop_time_ranges_) and the two in its place
  auto const at = [&]<std::size_t... I>(std::index_sequence<I...>) { std::size_t r = kOld; ((static_cast<void const*>(&std::get<I>(olds)) == &o.route_stop_time_ranges_ ? r = I : 0), ...); return r; }(std::make_index_sequence<kOld>{});
  auto moved = 0;
  [&]<std::size_t... I>(std::index_sequence<I...>) { ([&] {
      auto const one = [&]<std::size_t J>() { if constexpr (J < kNew) { using A = std::remove_cvref_t<std::tuple_element_t<I, decltype(olds)>>; using B = std::remove_cvref_t<std::tuple_element_t<J, decltype(news)>>;
        if constexpr (sizeof(A) == sizeof(B)) { std::get<J>(news) = std::move(reinterpret_cast<B&>(std::get<I>(olds))); ++moved; } else { fprintf(stderr, "member %zu has another size\n", I); std::abort(); } } };
      if (I < at) one.template operator()<I>(); else if (I > at) one.template operator()<I + 1>(); }(), ...); }(std::make_index_sequence<kOld>{});
  auto const old_times = std::move(n.route_stop_times_); n.route_stop_times_ = {};
  auto columns = std::size_t{0};
  for (auto r = route_idx_t{0U}; r != n.n_routes(); ++r) {
    auto const from = o.route_stop_time_ranges_[r].from_; auto const nt = static_cast<std::size_t>(n.route_transport_ranges_[r].size()); auto const ns = n.route_location_seq_[r].size();
    n.add_route_stop_times(ns, nt, [&](std::size_t const t, std::size_t const ev) { return old_times[static_cast<unsigned>(from + ev * nt + t)]; });
    // read back through the new accessor
    for (auto s = 0U; s != ns; ++s) for (auto const ev : {event_type::kArr, event_type::kDep}) { if (ev == event_type::kArr ? s == 0U : s + 1U == ns) continue;
      auto const c = n.event_times_at_stop(r, static_cast<stop_idx_t>(s), ev); auto const* w = &old_times[static_cast<unsigned>(from + nt * (s * 2 - (ev == event_type::kArr ? 1 : 0)))]; ++columns;
      if (!std::equal(c.begin(), c.end(), w)) { fprintf(stderr, "line %u stop %u differs\n", static_cast<unsigned>(r.v_), s); return 1; } }
  }
  printf("%d members moved, %u lines, %zu columns read back; stop times %zu -> %zu, long lines' blocks %zu\n", moved, n.n_routes(), columns, std::size_t{old_times.size()}, std::size_t{n.route_stop_times_.size()}, std::size_t{n.more_stop_columns_.size()});
  n.write(v[2]); _exit(0);
}
