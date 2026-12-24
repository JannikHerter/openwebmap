import sys
def sub(path, pairs):
    s=open(path).read()
    for a,b in pairs:
        assert s.count(a)==1,(path,s.count(a),a); s=s.replace(a,b)
    open(path,"w").write(s)
sub("src/valhalla/thor/lower_bounds.h",[
("  void* map_ = nullptr;\n","  // Has the disk fetch a few bytes without waiting for them.\n  void Ask(const void* from, size_t bytes) const;\n\n  void* map_ = nullptr;\n  int fd_ = -1;\n"),
("  uint32_t Evaluate(uint32_t vertex);\n","  uint32_t Evaluate(uint32_t vertex);\n  void Ask(const void* from, size_t bytes);\n"),
("  std::vector<std::unique_ptr<uint32_t[]>> pages_;\n","  std::vector<std::unique_ptr<uint32_t[]>> pages_;\n  std::vector<bool> asked_; // the file's pages this request has asked for\n"),
])
s=open("src/src/thor/lower_bounds.cc").read()
i=s.index("  // The search space upwards from the ends"); j=s.index("float LowerBounds::Get(")
s=s[:i]+'''  asked_.assign((file_->size_ >> 12) + 1, false);

  // The search space upwards from the ends, against the direction of travel for the way to them.
  std::vector<uint32_t> found;
  for (const auto& end : ends) {
    const auto vertex = VertexOf(end.node);
    const auto cost = static_cast<uint32_t>(std::max(end.cost, 0.f) / seconds_per_unit_);
    if (vertex == kNone) {
      continue;
    }
    const auto known = from_ends_.emplace(vertex, cost);
    if (known.second) {
      found.push_back(vertex);
    }
    known.first->second = std::min(known.first->second, cost);
  }
  // In rounds, so that the disk fetches what a whole round needs at once
  const auto* first_arc = file_->first_arc_;
  for (size_t next = 0; next < found.size();) {
    const auto last = found.size();
    for (auto i = next; i < last; ++i) {
      Ask(first_arc + found[i], 2 * sizeof(uint32_t));
    }
    for (auto i = next; i < last; ++i) {
      const auto from = first_arc[found[i]];
      Ask(file_->arcs_ + from, (first_arc[found[i] + 1] - from) * sizeof(LowerBoundsFile::Arc));
    }
    for (; next < last; ++next) {
      const auto vertex = found[next];
      for (auto arc = first_arc[vertex]; arc < first_arc[vertex + 1]; ++arc) {
        const auto& to = file_->arcs_[arc];
        if ((to_ ? to.in : to.out) != kNone && from_ends_.emplace(to.head, kNone).second) {
          found.push_back(to.head);
        }
      }
    }
  }
  // Every arc leads to a vertex with a lower number
  std::sort(found.begin(), found.end(), std::greater<uint32_t>());
  for (const auto vertex : found) {
    const auto cost = from_ends_[vertex];
    for (auto arc = first_arc[vertex]; arc < first_arc[vertex + 1]; ++arc) {
      const auto& to = file_->arcs_[arc];
      const auto weight = to_ ? to.in : to.out;
      if (weight != kNone) {
        auto& reached = from_ends_[to.head];
        reached = std::min(reached, cost + weight);
      }
    }
  }
}

void LowerBoundsFile::Ask(const void* from, size_t bytes) const {
  posix_fadvise(fd_, static_cast<const char*>(from) - static_cast<const char*>(map_), bytes,
                POSIX_FADV_WILLNEED);
}

void LowerBounds::Ask(const void* from, size_t bytes) {
  const auto at = static_cast<const char*>(from) - static_cast<const char*>(file_->map_);
  bool ask = false;
  for (auto page = at >> 12; bytes && page <= static_cast<ptrdiff_t>(at + bytes - 1) >> 12; ++page) {
    ask |= !asked_[page];
    asked_[page] = true;
  }
  if (ask) {
    file_->Ask(from, bytes);
  }
}

'''+s[j:]
for a,b in [("  if (map_) {\n    munmap(map_, size_);\n  }\n","  if (map_) {\n    munmap(map_, size_);\n  }\n  if (fd_ >= 0) {\n    close(fd_);\n  }\n"),("  close(fd);\n","  fd_ = fd;\n")]:
    assert s.count(a)==1,a; s=s.replace(a,b)
open("src/src/thor/lower_bounds.cc","w").write(s)
