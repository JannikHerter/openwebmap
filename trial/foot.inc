  // PRF=1 on a timetable without that profile: the default walks and those between stops up to 350 m apart that nothing links yet
  if (env("PRF", "0") == "1" && tt.locations_.footpaths_out_[1].size() == 0U) {
    auto& loc = tt.locations_; std::size_t n_new = 0; auto const n = tt.n_locations(); std::vector<std::vector<footpath>> out(n), in(n);
    for (auto l = location_idx_t{0U}; l != n; ++l) {
      for (auto const fp : loc.footpaths_out_[0][l]) out[to_idx(l)].push_back(fp);
      for (auto const fp : loc.footpaths_in_[0][l]) in[to_idx(l)].push_back(fp);
      if (tt.location_routes_[l].empty()) continue;
      auto const c = pos[l]; double const r = 350, dy = r / 111195., dx = dy / std::cos(c.lat_ * M_PI / 180);
      std::array<float, 2> const mi{float(c.lng_ - dx), float(c.lat_ - dy)}, ma{float(c.lng_ + dx), float(c.lat_ + dy)};
      loc.rtree_.search(mi, ma, [&](auto, auto, location_idx_t const x) { auto const d = geo::distance(c, pos[x]);
        if (x != l && d <= r && !tt.location_routes_[x].empty() && std::none_of(loc.footpaths_out_[0][l].begin(), loc.footpaths_out_[0][l].end(), [&](footpath const f) { return f.target() == x; })) {
          auto const m = duration_t{static_cast<int>(d * 1.3 / 1.2 / 60) + 2}; out[to_idx(l)].emplace_back(x, m); in[to_idx(x)].emplace_back(l, m); ++n_new; } return true; }); }
    auto const by = [](footpath const a, footpath const b) { return std::tuple{a.duration(), a.target()} < std::tuple{b.duration(), b.target()}; };
    for (auto l = 0U; l != n; ++l) { std::sort(out[l].begin(), out[l].end(), by); std::sort(in[l].begin(), in[l].end(), by); loc.footpaths_out_[1].emplace_back(out[l]); loc.footpaths_in_[1].emplace_back(in[l]); }
    loader::build_lb_graph<direction::kForward>(tt, 1U); loader::build_lb_graph<direction::kBackward>(tt, 1U); fprintf(stderr, "foot profile: %zu more walks\n", n_new);
  }
