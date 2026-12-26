// Makes a file of lower bounds smaller: the same numbers in fewer bits (lower_bounds_format.h).
// Then it reads both and compares every number.
//
//   valhalla_pack_lower_bounds <file.bounds> <packed file>
//   valhalla_pack_lower_bounds --plain <packed file> <file.bounds>    back, for an older router

#include "lower_bounds_format.h"

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

using namespace valhalla::thor;
using Format = LowerBoundsFormat;

namespace {

// (build-routing.sh keeps the plain file after a 1, but not after a kDamaged)
constexpr int kDamaged = 3;

[[noreturn]] void Fail(const std::string& what, int code = 1) {
  std::cerr << "Packing the lower bounds failed: " << what << "\n";
  std::exit(code);
}

struct Mapped {
  explicit Mapped(const std::string& path, int if_damaged = 1) {
    const int file = open(path.c_str(), O_RDONLY | O_CLOEXEC);
    struct stat info {};
    if (file < 0 || fstat(file, &info) != 0) {
      Fail("can't read " + path);
    }
    if (info.st_size == 0) {
      Fail(path + " is empty", if_damaged);
    }
    size = info.st_size;
    data = mmap(nullptr, size, PROT_READ, MAP_SHARED, file, 0);
    close(file);
    if (data == MAP_FAILED) {
      Fail("can't map " + path);
    }
    if (const std::string problem = tables.Open(data, size); !problem.empty()) {
      Fail(path + " " + problem, if_damaged);
    }
  }
  ~Mapped() {
    munmap(data, size);
  }
  Mapped(const Mapped&) = delete;
  Mapped& operator=(const Mapped&) = delete;

  void* data;
  size_t size;
  LowerBoundsTables tables;
};

// A group's bytes: what it has in common, then its numbers, bit after bit.
struct Bytes {
  std::vector<uint8_t> data;
  uint64_t pending = 0;
  uint32_t bits = 0;

  template <typename T> void Put(const T& common) {
    const auto* from = reinterpret_cast<const uint8_t*>(&common);
    data.insert(data.end(), from, from + sizeof(common));
  }
  void Add(uint32_t value, uint32_t width) {
    pending |= uint64_t{value} << bits;
    for (bits += width; bits >= 8; bits -= 8, pending >>= 8) {
      data.push_back(pending);
    }
  }
  void WholeByte() {
    if (bits) {
      data.push_back(pending);
    }
    pending = bits = 0;
  }
};

class Output {
public:
  explicit Output(const std::string& path) : path_(path), file_(fopen(path.c_str(), "wb")) {
    if (!file_) {
      Fail("can't write " + path);
    }
  }
  void Put(const void* data, size_t bytes) {
    if (bytes && fwrite(data, 1, bytes, file_) != bytes) {
      Fail("can't write " + path_);
    }
  }
  off_t At() {
    return ftello(file_);
  }
  void Go(off_t to) {
    if (fseeko(file_, to, SEEK_SET) != 0) {
      Fail("can't write " + path_);
    }
  }
  void Close() {
    if (fflush(file_) != 0 || fsync(fileno(file_)) != 0 || fclose(file_) != 0) {
      Fail("can't write " + path_);
    }
  }

private:
  std::string path_;
  FILE* file_;
};

// The table of the groups, then the groups, written by group(first, last, bytes). Returns the
// bytes of the groups, up to the next multiple of 8.
template <typename Group> uint64_t PutGroups(Output& out, uint64_t count, const Group& group) {
  std::vector<uint64_t> starts(Format::Groups(count) + 1);
  const auto table = out.At();
  out.Put(starts.data(), starts.size() * sizeof(starts[0]));
  uint64_t at = 0;
  Bytes bytes;
  for (size_t g = 0; g + 1 < starts.size(); ++g) {
    starts[g] = at;
    bytes.data.clear();
    group(g * Format::kGroup, std::min<uint64_t>((g + 1) * Format::kGroup, count), bytes);
    bytes.WholeByte();
    out.Put(bytes.data.data(), bytes.data.size());
    at += bytes.data.size();
  }
  starts.back() = at;
  const uint64_t end = (at + Format::kPadding + 7) / 8 * 8;
  const std::vector<uint8_t> padding(end - at);
  out.Put(padding.data(), padding.size());
  out.Go(table);
  out.Put(starts.data(), starts.size() * sizeof(starts[0]));
  out.Go(table + static_cast<off_t>(starts.size() * sizeof(starts[0]) + end));
  return end;
}

void PackNodes(const LowerBoundsTables& from, uint64_t first, uint64_t last, Bytes& bytes) {
  uint32_t least = Format::kNone, most = 0;
  for (auto n = first; n < last; ++n) {
    if (const auto vertex = from.Vertex(n); vertex != Format::kNone) {
      least = std::min(least, vertex);
      most = std::max(most, vertex);
    }
  }
  if (least == Format::kNone) {
    least = 0;
  }
  // (one more than the largest: all bits set is a node without a vertex)
  const auto width = std::max(1u, Format::Width(most - least + 1));
  bytes.Put(Format::NodeGroup{least, static_cast<uint8_t>(width)});
  for (auto n = first; n < last; ++n) {
    const auto vertex = from.Vertex(n);
    bytes.Add(vertex == Format::kNone ? static_cast<uint32_t>((uint64_t{1} << width) - 1)
                                      : vertex - least,
              width);
  }
}

void PackArcs(const LowerBoundsTables& from, uint64_t first, uint64_t last, Bytes& bytes) {
  std::vector<Format::Arc> arcs;
  std::vector<uint32_t> ends;
  uint32_t least_head = Format::kNone, most_head = 0, least_cost = Format::kNone, most_cost = 0;
  uint32_t most_more = 0;
  const auto more = [](const Format::Arc& arc) {
    return arc.out == Format::kNone || arc.in == Format::kNone
               ? 0
               : std::max(arc.out, arc.in) - std::min(arc.out, arc.in);
  };
  for (auto v = first; v < last; ++v) {
    from.Arcs(v, [&](const Format::Arc& arc) {
      const auto cost = std::min(arc.out, arc.in);
      if (cost == Format::kNone) {
        Fail("the file is damaged: an arc that is closed both ways", kDamaged);
      }
      least_head = std::min(least_head, arc.head);
      most_head = std::max(most_head, arc.head);
      least_cost = std::min(least_cost, cost);
      most_cost = std::max(most_cost, cost);
      most_more = std::max(most_more, more(arc));
      arcs.push_back(arc);
    });
    ends.push_back(arcs.size());
  }
  if (arcs.empty()) {
    least_head = least_cost = 0;
  }
  ends.resize(Format::kGroup, arcs.size()); // (the last group: vertices that aren't there)
  const Format::ArcGroup group{least_head,
                               least_cost,
                               static_cast<uint8_t>(Format::Width(arcs.size())),
                               static_cast<uint8_t>(Format::Width(most_head - least_head)),
                               static_cast<uint8_t>(Format::Width(most_cost - least_cost)),
                               static_cast<uint8_t>(Format::Width(most_more))};
  bytes.Put(group);
  for (const auto end : ends) {
    bytes.Add(end, group.end_bits);
  }
  bytes.WholeByte();
  for (const auto& arc : arcs) {
    bytes.Add(arc.head - least_head, group.head_bits);
    bytes.Add(std::min(arc.out, arc.in) - least_cost, group.cost_bits);
    bytes.Add(arc.in == Format::kNone    ? Format::kOnlyOut
              : arc.out == Format::kNone ? Format::kOnlyIn
              : arc.out <= arc.in        ? Format::kOutLower
                                         : Format::kInLower,
              2);
    bytes.Add(more(arc), group.more_bits);
  }
}

// Does every node name a vertex that is there, and every arc lead to a lower one? The router's
// search relies on it.
bool LeadsDown(const LowerBoundsTables& tables) {
  const auto& header = *tables.header;
  for (uint64_t n = 0; n < header.nodes; ++n) {
    if (const auto vertex = tables.Vertex(n); vertex != Format::kNone && vertex >= header.vertices) {
      return false;
    }
  }
  bool down = true;
  for (uint64_t v = 0; v < header.vertices; ++v) {
    tables.Arcs(v, [&](const Format::Arc& arc) { down = down && arc.head < v; });
  }
  return down;
}

void Compare(const LowerBoundsTables& a, const LowerBoundsTables& b) {
  const auto &x = *a.header, &y = *b.header;
  if (x.tiles != y.tiles || x.nodes != y.nodes || x.edges != y.edges || x.vertices != y.vertices ||
      x.arcs != y.arcs || x.costs != y.costs ||
      std::memcmp(a.tiles, b.tiles, x.tiles * sizeof(*a.tiles)) != 0 ||
      std::memcmp(a.turns, b.turns, x.edges) != 0) {
    Fail("the packed file has other tables");
  }
  for (uint64_t n = 0; n < x.nodes; ++n) {
    if (a.Vertex(n) != b.Vertex(n)) {
      Fail("the packed file has another vertex for node " + std::to_string(n));
    }
  }
  std::vector<Format::Arc> arcs;
  for (uint64_t v = 0; v < x.vertices; ++v) {
    arcs.clear();
    a.Arcs(v, [&](const Format::Arc& arc) { arcs.push_back(arc); });
    size_t next = 0;
    bool same = true;
    b.Arcs(v, [&](const Format::Arc& arc) {
      same = same && next < arcs.size() && std::memcmp(&arc, &arcs[next], sizeof(arc)) == 0;
      ++next;
    });
    if (!same || next != arcs.size()) {
      Fail("the packed file has other arcs for vertex " + std::to_string(v));
    }
  }
}

// Is the packed file exactly what the plain one made of it would be packed to? Not if a width, an
// end or a sum in it can't be, which reading alone passes over.
void CompareGroups(const LowerBoundsTables& packed, const LowerBoundsTables& plain) {
  Bytes bytes;
  const auto same = [&](const LowerBoundsTables::Span& group) {
    bytes.WholeByte();
    if (group.bytes != bytes.data.size() + Format::kPadding ||
        std::memcmp(group.from, bytes.data.data(), bytes.data.size()) != 0) {
      Fail("the packed file is damaged", kDamaged);
    }
    bytes.data.clear();
  };
  const auto &nodes = packed.header->nodes, &vertices = packed.header->vertices;
  for (uint64_t n = 0; n < nodes; n += Format::kGroup) {
    PackNodes(plain, n, std::min<uint64_t>(n + Format::kGroup, nodes), bytes);
    same(packed.NodeData(n));
  }
  for (uint64_t v = 0; v < vertices; v += Format::kGroup) {
    PackArcs(plain, v, std::min<uint64_t>(v + Format::kGroup, vertices), bytes);
    same(packed.ArcData(v));
  }
}

void WritePacked(const LowerBoundsTables& from, Output& out) {
  auto header = *from.header;
  header.magic = Format::kPackedMagic;
  Format::Sizes sizes{};
  out.Put(&header, sizeof(header));
  out.Put(&sizes, sizeof(sizes));
  out.Put(from.tiles, header.tiles * sizeof(*from.tiles));
  sizes.nodes = PutGroups(out, header.nodes, [&](uint64_t first, uint64_t last, Bytes& bytes) {
    PackNodes(from, first, last, bytes);
  });
  sizes.arcs = PutGroups(out, header.vertices, [&](uint64_t first, uint64_t last, Bytes& bytes) {
    PackArcs(from, first, last, bytes);
  });
  out.Put(from.turns, header.edges);
  out.Go(sizeof(header));
  out.Put(&sizes, sizeof(sizes));
}

void WritePlain(const LowerBoundsTables& from, Output& out) {
  auto header = *from.header;
  header.magic = Format::kMagic;
  out.Put(&header, sizeof(header));
  out.Put(from.tiles, header.tiles * sizeof(*from.tiles));
  for (uint64_t n = 0; n < header.nodes; ++n) {
    const auto vertex = from.Vertex(n);
    out.Put(&vertex, sizeof(vertex));
  }
  uint32_t end = 0;
  out.Put(&end, sizeof(end));
  for (uint64_t v = 0; v < header.vertices; ++v) {
    from.Arcs(v, [&](const Format::Arc&) { ++end; });
    out.Put(&end, sizeof(end));
  }
  // (a group with a width that can't be reads as empty)
  if (end != header.arcs) {
    Fail("the packed file is damaged: " + std::to_string(end) + " of " + std::to_string(header.arcs) + " arcs",
         kDamaged);
  }
  for (uint64_t v = 0; v < header.vertices; ++v) {
    from.Arcs(v, [&](const Format::Arc& arc) { out.Put(&arc, sizeof(arc)); });
  }
  out.Put(from.turns, header.edges);
}

} // namespace

int main(int argc, char** argv) {
  const bool to_plain = argc > 1 && std::string(argv[1]) == "--plain";
  if (argc != (to_plain ? 4 : 3)) {
    std::cerr << "usage: valhalla_pack_lower_bounds [--plain] <from> <to>\n";
    return 2;
  }
  const std::string name = argv[argc - 2], to = argv[argc - 1], part = to + ".part";
  const Mapped before(name, kDamaged);
  if (before.tables.packed != to_plain) {
    Fail(name + (to_plain ? " is plain already" : " is packed already"));
  }
  if (!before.tables.IndexesRise() || !LeadsDown(before.tables)) {
    Fail(name + " is damaged", kDamaged);
  }
  Output out(part);
  to_plain ? WritePlain(before.tables, out) : WritePacked(before.tables, out);
  out.Close();
  const Mapped after(part);
  Compare(before.tables, after.tables);
  if (to_plain) {
    CompareGroups(before.tables, after.tables);
  }
  if (rename(part.c_str(), to.c_str()) != 0) {
    Fail("can't write " + to);
  }
  std::cerr << "Lower bounds " << to << ": " << (before.size >> 20) << " → " << (after.size >> 20)
            << " MB, every number compared\n";
}
