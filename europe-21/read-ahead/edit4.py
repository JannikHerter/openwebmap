def sub(path, pairs):
    s=open(path).read()
    for a,b in pairs:
        assert s.count(a)==1,(path,s.count(a),a); s=s.replace(a,b)
    open(path,"w").write(s)
sub("src/valhalla/thor/lower_bounds.h",[
("  static constexpr uint32_t kPageBits = 10;\n","  static constexpr uint32_t kAsked = kNone - 2; // unknown too, but its arcs are on their way\n  static constexpr uint32_t kPageBits = 10;\n"),
("  uint32_t Evaluate(uint32_t vertex);\n","  uint32_t Evaluate(uint32_t vertex);\n  void Fetch(uint32_t vertex);\n"),
])
sub("src/src/thor/lower_bounds.cc",[
("  const auto cost = vertex == kNone ? kNone : Evaluate(vertex);\n","""  static const bool rounds = getenv("OWM_ROUNDS");
  if (rounds && vertex != kNone && Slot(vertex) == kUnknown) {
    Fetch(vertex);
  }
  const auto cost = vertex == kNone ? kNone : Evaluate(vertex);
"""),
("  if (slot != kUnknown) {\n    return slot;","  if (slot < kAsked || slot == kNone) {\n    return slot;"),
("float LowerBounds::Get(","""void LowerBounds::Fetch(uint32_t vertex) {
  static std::vector<uint32_t> found;
  found.assign(1, vertex);
  Slot(vertex) = kAsked;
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
      for (auto arc = first_arc[found[next]]; arc < first_arc[found[next] + 1]; ++arc) {
        const auto& to = file_->arcs_[arc];
        if ((to_ ? to.out : to.in) != kNone && Slot(to.head) == kUnknown) {
          Slot(to.head) = kAsked;
          found.push_back(to.head);
        }
      }
    }
  }
}

float LowerBounds::Get("""),
("""  bool ask = false;
  for (auto page""","""  static const long before = getenv("OWM_BEFORE") ? atol(getenv("OWM_BEFORE")) : 0, after = getenv("OWM_AFTER") ? atol(getenv("OWM_AFTER")) : 0;
  if (before || after) {
    if (!bytes || asked_[at >> 12]) return;
    // the first page alone and at once, the others behind it
    long first = std::max(0l, (at >> 12) - before), last = std::min<long>(asked_.size() - 1, ((at + bytes - 1) >> 12) + after);
    for (long p = first; p <= last;) { if (asked_[p]) { ++p; continue; } long q = p; while (q <= last && !asked_[q]) asked_[q++] = true;
      posix_fadvise(file_->fd_, p << 12, (q - p) << 12, POSIX_FADV_WILLNEED); p = q; }
    return;
  }
  bool ask = false;
  for (auto page"""),
])
