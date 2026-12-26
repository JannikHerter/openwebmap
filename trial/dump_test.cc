// OWM_NOW and OWM_GIVEN: two timetables of the same files, one built without nigiri-transfers. OWM_PAIRS: pairs.py's list.
// How long each change is in both, per file, and every change that differs.
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include "gtest/gtest.h"
#include "nigiri/timetable.h"
using namespace nigiri;
namespace {
int len(timetable const& tt, unsigned p, location_idx_t a, location_idx_t b) {
  if (a == b) return static_cast<int>(tt.locations_.transfer_time_[a].count());   // the change at one place
  if (tt.locations_.footpaths_out_[p].size() <= to_idx(a)) return -1;
  for (auto const fp : tt.locations_.footpaths_out_[p][a]) if (fp.target() == b) return static_cast<int>(fp.duration().count());
  return -1;
}
}  // namespace
TEST(owm, dump) {
  auto const x = timetable::read(std::getenv("OWM_NOW")); auto const y = timetable::read(std::getenv("OWM_GIVEN"));
  auto const* now = &*x; auto const* given = &*y;
  auto out = std::ofstream{std::getenv("OWM_OUT")};
  auto in = std::ifstream{std::getenv("OWM_PAIRS")}; auto line = std::string{};
  auto pairs = std::set<std::pair<location_idx_t, location_idx_t>>{};
  while (std::getline(in, line)) {
    auto s = std::stringstream{line}; std::string src, fid, a, b, sec;
    std::getline(s, src, '\t'); std::getline(s, fid, '\t'); std::getline(s, a, '\t'); std::getline(s, b, '\t'); std::getline(s, sec, '\t');
    out << "P\t" << fid << '\t' << a << '\t' << b << '\t' << sec;
    for (auto const* tt : {now, given}) {
      auto const i = source_idx_t{static_cast<unsigned>(std::stoul(src))};
      auto const f = tt->find(location_id{a, i}), t = tt->find(location_id{b, i});
      if (tt == now && f && t) pairs.emplace(*f, *t);
      for (auto const p : {0U, 1U}) out << '\t' << (f && t ? len(*tt, p, *f, *t) : -2);
    }
    out << '\n';
  }
  // every change of the one that is another in the other (the same files: the same places in both)
  if (now->n_locations() == given->n_locations()) {
    for (auto l = location_idx_t{0U}; l != now->n_locations(); ++l) {   // the time to change at the place itself
      if (now->locations_.ids_[l].view() != given->locations_.ids_[l].view()) { out << "X\tother places\t" << to_idx(l) << '\n'; break; }
      auto const a = static_cast<int>(now->locations_.transfer_time_[l].count()), b = static_cast<int>(given->locations_.transfer_time_[l].count());
      if (a != b) out << "T\t" << to_idx(now->locations_.src_[l]) << '\t' << now->locations_.ids_[l].view() << '\t' << a << '\t' << b << '\n';
    }
    for (auto const p : {0U, 1U}) {
      auto n = std::map<unsigned, std::array<std::uint64_t, 6>>{};
      for (auto l = location_idx_t{0U}; l != now->n_locations(); ++l) {
        if (now->locations_.footpaths_out_[p].size() <= to_idx(l) || given->locations_.footpaths_out_[p].size() <= to_idx(l)) break;
        auto& c = n[static_cast<unsigned>(to_idx(now->locations_.src_[l]))];
        auto const u = now->locations_.footpaths_out_[p][l], v = given->locations_.footpaths_out_[p][l];
        auto m = std::map<location_idx_t, std::pair<int, int>>{};
        for (auto const fp : u) m[fp.target()] = {static_cast<int>(fp.duration().count()), -1};
        for (auto const fp : v) { auto& e = m.try_emplace(fp.target(), -1, -1).first->second; e.second = static_cast<int>(fp.duration().count()); }
        for (auto const& [t, d] : m) {
          ++c[0];
          if (d.first == d.second) continue;
          if (!pairs.contains({l, t})) {   // no time of the file's for it: which places, and their own times to change
            auto const own = [&](timetable const& x, location_idx_t const i) { return static_cast<int>(x.locations_.transfer_time_[i].count()); };
            out << "D\t" << p << '\t' << to_idx(now->locations_.src_[l]) << '\t' << now->locations_.ids_[l].view() << '\t' << now->locations_.ids_[t].view() << '\t'
                << d.first << '\t' << d.second << '\t' << own(*now, l) << '\t' << own(*given, l) << '\t' << own(*now, t) << '\t' << own(*given, t) << '\n';
          }
          ++c[d.second == -1 ? 1 : d.first == -1 ? 2 : d.second > d.first ? (d.second == d.first + 1 ? 3 : 4) : 5];
        }
      }
      for (auto const& [s, c] : n) { out << "S\t" << p << '\t' << s; for (auto const v : c) out << '\t' << v; out << '\n'; }
    }
  } else { out << "X\t" << now->n_locations() << '\t' << given->n_locations() << '\n'; }
}
