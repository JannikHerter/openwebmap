#ifndef VALHALLA_THOR_LOWER_BOUNDS_FORMAT_H_
#define VALHALLA_THOR_LOWER_BOUNDS_FORMAT_H_

// How a file of lower bounds (lower_bounds.h) is laid out. Without anything of Valhalla, so that
// pack_lower_bounds.cc and its test compile alone.
//
//   "WBOUNDS2"  Header, Tiles, a vertex per node, where each vertex' arcs start, the arcs, a turn
//               per edge: plain numbers. build_lower_bounds.cc writes it.
//   "WBOUNDS3"  the same numbers in fewer bits, almost a third smaller. Nodes and vertices are taken 64 at a
//               time: what they have in common once, then only as many bits per number as the
//               largest of them needs. A table says where each such group starts, so that
//               a request reads one group as directly as it read one vertex.
//               pack_lower_bounds.cc makes it of a plain one, and back.
//
// Both are read. Numbers are little-endian, as on every machine this runs on.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>

namespace valhalla {
namespace thor {

struct LowerBoundsFormat {
  static constexpr uint64_t kMagic = 0x3253444e554f4257;       // "WBOUNDS2"
  static constexpr uint64_t kPackedMagic = 0x3353444e554f4257; // "WBOUNDS3"
  static constexpr uint32_t kNone = std::numeric_limits<uint32_t>::max();
  static constexpr uint32_t kGroup = 64;
  // after each packed part: a number is read with the seven bytes behind it
  static constexpr size_t kPadding = 8;

  struct Header {
    uint64_t magic, tiles, nodes, edges, vertices, arcs, costs, unused;
  };
  // Packed files: after the header, the bytes of the two packed parts without their tables.
  struct Sizes {
    uint64_t nodes, arcs;
  };
  // Where a tile's nodes and edges start in their tables, and what the tile must look like.
  struct Tile {
    uint64_t id, first_node, nodes, first_edge, edges, fingerprint;
  };
  // From a vertex to one that was contracted later. kNone: closed in that direction.
  struct Arc {
    uint32_t head, out, in;
  };

  // A packed group of nodes: this, then a number per node. All bits set: the node has no vertex.
#pragma pack(push, 1)
  struct NodeGroup {
    uint32_t least;
    uint8_t bits;
  };
  // A packed group of vertices: this, then where each vertex' arcs end (counted in the group),
  // then the arcs from the next whole byte on: head, the lower cost, which direction has it, and
  // how much more the other one costs.
  struct ArcGroup {
    uint32_t least_head, least_cost;
    uint8_t end_bits, head_bits, cost_bits, more_bits;
  };
#pragma pack(pop)
  enum Direction : uint32_t { kOutLower, kInLower, kOnlyOut, kOnlyIn };

  static uint64_t Groups(uint64_t count) {
    return (count + kGroup - 1) / kGroup;
  }
  static uint32_t Width(uint32_t value) {
    return value ? 32 - __builtin_clz(value) : 0;
  }
  // (kNone if it doesn't fit, which only a damaged file has: not a small number again)
  static uint32_t Sum(uint32_t least, uint32_t value) {
    return static_cast<uint32_t>(std::min<uint64_t>(uint64_t{least} + value, kNone));
  }
  // `bits` (up to 32) from bit `at` on
  static uint32_t Bits(const uint8_t* data, uint64_t at, uint32_t bits) {
    uint64_t word;
    std::memcpy(&word, data + (at >> 3), sizeof(word));
    return static_cast<uint32_t>((word >> (at & 7)) & ((uint64_t{1} << bits) - 1));
  }
};

// The tables of a file in memory, in either format. What it points to has to be fetched before it
// is read: the part an index says first, then the data.
// Open looks at the header and the tiles only, to leave the rest on the disk. So each place in the
// file that the file itself names is checked when it is used: a damaged one reads as empty.
class LowerBoundsTables : public LowerBoundsFormat {
public:
  struct Span {
    const void* from;
    size_t bytes;
  };

  // What is wrong, or "".
  const char* Open(const void* data, size_t size) {
    const auto* at = static_cast<const uint8_t*>(data);
    if (size < sizeof(Header)) {
      return "is cut off";
    }
    header = reinterpret_cast<const Header*>(at);
    packed = header->magic == kPackedMagic;
    if (!packed && header->magic != kMagic) {
      return "is no file of this version";
    }
    // (more than fits in a file of this size, by far: the sums below could overflow)
    const uint64_t most = size * kGroup;
    if (header->tiles > size || header->edges > size || header->nodes > most ||
        header->vertices > most || header->arcs > most) {
      return "is damaged";
    }
    uint64_t expected = sizeof(Header) + header->tiles * sizeof(Tile) + header->edges;
    if (!packed) {
      expected += (header->nodes + header->vertices + 1) * sizeof(uint32_t) + header->arcs * sizeof(Arc);
      if (size != expected) {
        return "is cut off";
      }
      tiles = reinterpret_cast<const Tile*>(header + 1);
      vertex_ = reinterpret_cast<const uint32_t*>(tiles + header->tiles);
      first_arc_ = vertex_ + header->nodes;
      arcs_ = reinterpret_cast<const Arc*>(first_arc_ + header->vertices + 1);
      turns = reinterpret_cast<const uint8_t*>(arcs_ + header->arcs);
      return CheckTiles();
    }
    if (size < sizeof(Header) + sizeof(Sizes)) {
      return "is cut off";
    }
    const auto* sizes = reinterpret_cast<const Sizes*>(header + 1);
    if (sizes->nodes > size || sizes->arcs > size || sizes->nodes % 8 || sizes->arcs % 8 ||
        sizes->nodes < kPadding || sizes->arcs < kPadding) {
      return "is damaged";
    }
    const auto node_groups = Groups(header->nodes), arc_groups = Groups(header->vertices);
    expected += sizeof(Sizes) + (node_groups + 1 + arc_groups + 1) * sizeof(uint64_t) +
                sizes->nodes + sizes->arcs;
    if (size != expected) {
      return "is cut off";
    }
    tiles = reinterpret_cast<const Tile*>(sizes + 1);
    node_groups_ = reinterpret_cast<const uint64_t*>(tiles + header->tiles);
    node_data_ = reinterpret_cast<const uint8_t*>(node_groups_ + node_groups + 1);
    arc_groups_ = reinterpret_cast<const uint64_t*>(node_data_ + sizes->nodes);
    arc_data_ = reinterpret_cast<const uint8_t*>(arc_groups_ + arc_groups + 1);
    turns = arc_data_ + sizes->arcs;
    node_bytes_ = sizes->nodes - kPadding;
    arc_bytes_ = sizes->arcs - kPadding;
    return CheckTiles();
  }

  Span NodeIndex(uint64_t node) const {
    return packed ? Span{node_groups_ + node / kGroup, 2 * sizeof(uint64_t)} : Span{nullptr, 0};
  }
  Span NodeData(uint64_t node) const {
    return packed ? GroupData(node_groups_, node_data_, node_bytes_, node / kGroup)
                  : Span{vertex_ + node, sizeof(uint32_t)};
  }
  // A node's vertex. Its copies on the hierarchy levels share one.
  uint32_t Vertex(uint64_t node) const {
    if (!packed) {
      return vertex_[node];
    }
    const auto span = NodeData(node);
    NodeGroup group;
    if (span.bytes < sizeof(group) + kPadding) {
      return kNone;
    }
    const auto* data = static_cast<const uint8_t*>(span.from);
    std::memcpy(&group, data, sizeof(group));
    if (group.bits > 32 ||
        (node % kGroup + 1) * group.bits > (span.bytes - sizeof(group) - kPadding) * 8) {
      return kNone;
    }
    const auto value = Bits(data + sizeof(group), node % kGroup * group.bits, group.bits);
    return value == (uint64_t{1} << group.bits) - 1 ? kNone : Sum(group.least, value);
  }

  Span ArcIndex(uint32_t vertex) const {
    return packed ? Span{arc_groups_ + vertex / kGroup, 2 * sizeof(uint64_t)}
                  : Span{first_arc_ + vertex, 2 * sizeof(uint32_t)};
  }
  Span ArcData(uint32_t vertex) const {
    if (packed) {
      return GroupData(arc_groups_, arc_data_, arc_bytes_, vertex / kGroup);
    }
    const uint64_t from = first_arc_[vertex], to = first_arc_[vertex + 1];
    return from < to && to <= header->arcs ? Span{arcs_ + from, (to - from) * sizeof(Arc)}
                                           : Span{nullptr, 0};
  }
  // use(arc) for each arc of a vertex, in the order of the file
  template <typename Use> void Arcs(uint32_t vertex, const Use& use) const {
    const auto span = ArcData(vertex);
    if (!packed) {
      const auto* arc = static_cast<const Arc*>(span.from);
      for (const auto* last = arc + span.bytes / sizeof(Arc); arc != last; ++arc) {
        use(*arc);
      }
      return;
    }
    ArcGroup group;
    if (span.bytes < sizeof(group) + kPadding) {
      return;
    }
    const auto* data = static_cast<const uint8_t*>(span.from);
    std::memcpy(&group, data, sizeof(group));
    data += sizeof(group);
    const uint64_t bytes = span.bytes - sizeof(group) - kPadding;
    if (std::max({group.end_bits, group.head_bits, group.cost_bits, group.more_bits}) > 32 ||
        EndBytes(group) > bytes) {
      return;
    }
    const auto place = vertex % kGroup;
    auto next = place ? Bits(data, (place - 1) * group.end_bits, group.end_bits) : 0;
    const auto end = Bits(data, place * group.end_bits, group.end_bits);
    data += EndBytes(group);
    const auto arc_bits = group.head_bits + group.cost_bits + 2 + group.more_bits;
    if (uint64_t{end} * arc_bits > (bytes - EndBytes(group)) * 8) {
      return;
    }
    for (auto at = uint64_t{next} * arc_bits; next < end; ++next, at += arc_bits) {
      auto bit = at;
      const auto head = Sum(group.least_head, Bits(data, bit, group.head_bits));
      const auto cost = Sum(group.least_cost, Bits(data, bit += group.head_bits, group.cost_bits));
      const auto direction = Bits(data, bit += group.cost_bits, 2);
      const auto other = Sum(cost, Bits(data, bit + 2, group.more_bits));
      use(Arc{head, direction == kOutLower || direction == kOnlyOut ? cost
                    : direction == kInLower                         ? other
                                                                    : kNone,
              direction == kInLower || direction == kOnlyIn ? cost
              : direction == kOutLower                      ? other
                                                            : kNone});
    }
  }

  // Do the indexes lead through all of the data once, without a gap? Reads them whole, which Open
  // doesn't: for the packer, so that it leaves nothing out of a damaged file.
  bool IndexesRise() const {
    if (!packed) {
      return Rises(first_arc_, header->vertices, header->arcs, 0);
    }
    // (up to 7 bytes follow the last group, to the next multiple of 8)
    return Rises(node_groups_, Groups(header->nodes), node_bytes_, 7) &&
           Rises(arc_groups_, Groups(header->vertices), arc_bytes_, 7);
  }

  static size_t EndBytes(const ArcGroup& group) {
    return (kGroup * group.end_bits + 7) / 8;
  }

  const Header* header = nullptr;
  const Tile* tiles = nullptr;
  const uint8_t* turns = nullptr; // per edge
  bool packed = false;

private:
  // from 0 to `end`, or up to `spare` before it
  template <typename Number>
  static bool Rises(const Number* index, uint64_t count, uint64_t end, uint64_t spare) {
    return index[0] == 0 && std::is_sorted(index, index + count + 1) && index[count] <= end &&
           end - index[count] <= spare;
  }
  const char* CheckTiles() const {
    for (const auto* tile = tiles; tile != tiles + header->tiles; ++tile) {
      if (tile->nodes > header->nodes || tile->first_node > header->nodes - tile->nodes ||
          tile->edges > header->edges || tile->first_edge > header->edges - tile->edges) {
        return "is damaged";
      }
    }
    return "";
  }
  // (with the bytes behind it that Bits reads along)
  static Span GroupData(const uint64_t* groups, const uint8_t* data, uint64_t size, uint64_t group) {
    const auto from = groups[group], to = groups[group + 1];
    return from <= to && to <= size ? Span{data + from, to - from + kPadding} : Span{nullptr, 0};
  }

  const uint32_t *vertex_ = nullptr, *first_arc_ = nullptr;
  const Arc* arcs_ = nullptr;
  const uint64_t *node_groups_ = nullptr, *arc_groups_ = nullptr;
  const uint8_t *node_data_ = nullptr, *arc_data_ = nullptr;
  uint64_t node_bytes_ = 0, arc_bytes_ = 0; // without the padding
};

} // namespace thor
} // namespace valhalla

#endif // VALHALLA_THOR_LOWER_BOUNDS_FORMAT_H_
