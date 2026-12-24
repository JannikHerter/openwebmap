def sub(path, pairs):
    s=open(path).read()
    for a,b in pairs:
        assert s.count(a)==1,(path,s.count(a),a); s=s.replace(a,b)
    open(path,"w").write(s)
sub("src/valhalla/thor/lower_bounds.h",[
("  void* map_ = nullptr;\n","  // Has the disk fetch a block without waiting for it. Does nothing if it is in memory.\n  void Fetch(size_t block) const;\n\n  int fd_ = -1;\n  void* map_ = nullptr;\n"),
("  static constexpr uint32_t kPageBits = 10;\n","  static constexpr uint32_t kFetched = kNone - 2; // unknown too, but its arcs are on their way\n  static constexpr uint32_t kPageBits = 10;\n"),
("  uint32_t Evaluate(uint32_t vertex);\n","""  uint32_t Evaluate(uint32_t vertex);
  // Everything in the file has to be fetched before it is read (see LowerBoundsFile::Open).
  void Fetch(const void* from, size_t bytes);
  // The arcs of these vertices and of all that `reach` adds while it looks at them, the whole way
  // up. In rounds, so that the disk has many blocks to fetch at the same time.
  template <typename Reach> void FetchUpwards(std::vector<uint32_t>& vertices, const Reach& reach);
"""),
("  std::vector<std::unique_ptr<uint32_t[]>> pages_;\n","  std::vector<std::unique_ptr<uint32_t[]>> pages_;\n  std::vector<bool> fetched_;     // the file's blocks this request has fetched\n  std::vector<uint32_t> upwards_; // Get's, to keep its memory\n"),
])
p="src/src/thor/lower_bounds.cc"
sub(p,[
("  if (map_) {\n    munmap(map_, size_);\n  }\n","  if (map_) {\n    munmap(map_, size_);\n  }\n  if (fd_ >= 0) {\n    close(fd_);\n  }\n"),
("  const int fd = open(path","  fd_ = open(path"),("  if (fd < 0) {","  if (fd_ < 0) {"),("fstat(fd, &info)","fstat(fd_, &info)"),("MAP_SHARED, fd, 0","MAP_SHARED, fd_, 0"),
("  close(fd);\n",""),
("""  // a query reads a few arcs here and there: reading ahead would fill the memory with others
  madvise(map_, size_, MADV_RANDOM);
""","""  // A query reads a few arcs here and there. The kernel would read 128 KB around each of them and
  // fill the memory with others. MADV_RANDOM turns that off, but the kernel then also takes these
  // pages for ones that nobody reads twice, and drops them first when memory is short. So the
  // queries fetch small blocks themselves before they read them (LowerBounds::Fetch).
"""),
("  pages_.clear();\n","  pages_.clear();\n  fetched_.clear();\n"),
("  pages_.resize((file_->vertices_ >> kPageBits) + 1);\n","  pages_.resize((file_->vertices_ >> kPageBits) + 1);\n  fetched_.resize((file_->size_ >> kBlockBits) + 1);\n"),
("  const auto cost = vertex == kNone ? kNone : Evaluate(vertex);\n","""  if (vertex == kNone) {
    return std::numeric_limits<float>::infinity();
  }
  if (Slot(vertex) == kUnknown) {
    Slot(vertex) = kFetched;
    upwards_.assign(1, vertex);
    FetchUpwards(upwards_, [this](uint32_t, const LowerBoundsFile::Arc& arc) {
      if ((to_ ? arc.out : arc.in) == kNone || Slot(arc.head) != kUnknown) {
        return false;
      }
      Slot(arc.head) = kFetched;
      return true;
    });
  }
  const auto cost = Evaluate(vertex);
"""),
("  if (slot != kUnknown) {\n    return slot;","  if (slot != kUnknown && slot != kFetched) {\n    return slot;"),
("""  return tile && edge.id() < tile->edges
             ? LowerBoundsFile::TurnCost(file_->turns_[tile->first_edge + edge.id()]) *
                   seconds_per_unit_
             : 0.f;
""","""  if (!tile || edge.id() >= tile->edges) {
    return 0.f;
  }
  const auto* turn = file_->turns_ + tile->first_edge + edge.id();
  Fetch(turn, sizeof(*turn));
  return LowerBoundsFile::TurnCost(*turn) * seconds_per_unit_;
"""),
("""  return tile && node.id() < tile->nodes ? file_->vertex_[tile->first_node + node.id()] : kNone;
""","""  if (!tile || node.id() >= tile->nodes) {
    return kNone;
  }
  const auto* vertex = file_->vertex_ + tile->first_node + node.id();
  Fetch(vertex, sizeof(*vertex));
  return *vertex;
"""),
("""void LowerBounds::Clear() {""","""namespace {
#ifndef OWM_BLOCK
#define OWM_BLOCK 14
#endif
// 16 KB: the arcs of the vertices around are read soon too, and four pages take the disk hardly
// longer than one.
const uint32_t kBlockBits = getenv("OWM_BLOCK") ? atoi(getenv("OWM_BLOCK")) : OWM_BLOCK;
} // namespace

void LowerBoundsFile::Fetch(size_t block) const {
  posix_fadvise(fd_, block << kBlockBits, 1u << kBlockBits, POSIX_FADV_WILLNEED);
}

void LowerBounds::Fetch(const void* from, size_t bytes) {
  const size_t at = static_cast<const char*>(from) - static_cast<const char*>(file_->map_);
  for (auto block = at >> kBlockBits; block <= (at + bytes - 1) >> kBlockBits; ++block) {
    if (!fetched_[block]) {
      fetched_[block] = true;
      file_->Fetch(block);
    }
  }
}

template <typename Reach>
void LowerBounds::FetchUpwards(std::vector<uint32_t>& vertices, const Reach& reach) {
  const auto* first_arc = file_->first_arc_;
  for (size_t next = 0; next < vertices.size();) {
    const auto last = vertices.size();
    for (auto i = next; i < last; ++i) {
      Fetch(first_arc + vertices[i], 2 * sizeof(*first_arc));
    }
    for (auto i = next; i < last; ++i) {
      const auto from = first_arc[vertices[i]], to = first_arc[vertices[i] + 1];
      if (from != to) {
        Fetch(file_->arcs_ + from, (to - from) * sizeof(LowerBoundsFile::Arc));
      }
    }
    for (; next < last; ++next) {
      const auto vertex = vertices[next];
      for (auto arc = first_arc[vertex]; arc < first_arc[vertex + 1]; ++arc) {
        if (reach(vertex, file_->arcs_[arc])) {
          vertices.push_back(file_->arcs_[arc].head);
        }
      }
    }
  }
}

void LowerBounds::Clear() {"""),
])
s=open(p).read()
i=s.index("  // The search space upwards from the ends"); j=s.index("float LowerBounds::Get(")
s=s[:i]+'''  // The search space upwards from the ends, against the direction of travel for the way to them.
  std::vector<uint32_t> found;
  for (const auto& end : ends) {
    const auto vertex = VertexOf(end.node);
    if (vertex == kNone) {
      continue;
    }
    const auto cost = static_cast<uint32_t>(std::max(end.cost, 0.f) / seconds_per_unit_);
    const auto known = from_ends_.emplace(vertex, cost);
    if (known.second) {
      found.push_back(vertex);
    }
    known.first->second = std::min(known.first->second, cost);
  }
  const auto weight = [this](const LowerBoundsFile::Arc& arc) { return to_ ? arc.in : arc.out; };
  FetchUpwards(found, [&](uint32_t, const LowerBoundsFile::Arc& arc) {
    return weight(arc) != kNone && from_ends_.emplace(arc.head, kNone).second;
  });
  // An arc leads to a vertex with a lower number, so from the highest one down each vertex has its
  // cost when its arcs are looked at.
  std::sort(found.begin(), found.end(), std::greater<uint32_t>());
  for (const auto vertex : found) {
    const auto cost = from_ends_[vertex];
    for (auto i = file_->first_arc_[vertex]; i < file_->first_arc_[vertex + 1]; ++i) {
      const auto& arc = file_->arcs_[i];
      if (weight(arc) != kNone) {
        auto& reached = from_ends_[arc.head];
        reached = std::min(reached, cost + weight(arc));
      }
    }
  }
}

'''+s[j:]
s=s.replace("[this](uint32_t, const","[this](const").replace("[&](uint32_t, const","[&](const").replace("reach(vertex, file_->arcs_[arc])","reach(file_->arcs_[arc])")
open(p,"w").write(s)
