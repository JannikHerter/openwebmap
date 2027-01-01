#ifndef VALHALLA_THOR_LOWER_BOUNDS_H_
#define VALHALLA_THOR_LOWER_BOUNDS_H_

// Lower bounds for Valhalla's A*: at least how much it costs to get from a node to the end of
// the route. Valhalla's own bound is the distance as the crow flies at the highest speed, which
// is far too low: the search then looks at most of the country around the route. These bounds are
// the exact cost of the way over the empty road network ("CH-Potentials", Strasser and Zeitz
// 2021): live traffic, closures and turn restrictions only make a way more expensive, so they
// stay below the real cost while the search still sees every live speed.
//
// build_lower_bounds.cc computes a contraction hierarchy per metric once per road graph and
// writes it to a file. A request walks through a few thousand of its vertices.
// ADR 0023 and docs/architecture.md have the whole story.

#include <valhalla/baldr/graphid.h>
#include <valhalla/baldr/graphreader.h>
#include <valhalla/proto/options.pb.h>
#include <valhalla/thor/lower_bounds_format.h>
#include <valhalla/thor/pathinfo.h>

#include <boost/property_tree/ptree_fwd.hpp>

#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace valhalla {
namespace thor {

// One set of edge costs a file is built for: the cheapest of some costings. A request can use it
// when its costing is one of them, with options that make no road cheaper. The closer the costs
// are to the request's, the fewer roads its search looks at.
struct LowerBoundsProfile {
  const char* costing;
  const char* options; // JSON, as in a request's costing_options
};
struct LowerBoundsMetric {
  const char* name; // the file: <directory>/<name>.bounds
  bool shortcuts;   // the search takes the shortcut edges of the upper hierarchy levels
  std::vector<LowerBoundsProfile> profiles;
};
const std::vector<LowerBoundsMetric>& LowerBoundsMetrics();

// The costing of a profile with all defaults filled in, as a request's would be.
Costing LowerBoundsCosting(const LowerBoundsProfile& profile);

// A memory-mapped file, plain or packed (lower_bounds_format.h).
class LowerBoundsFile : public LowerBoundsFormat {
public:
  static constexpr float kUnitsPerSecond = 100.f;

  // The cheapest turn into an edge, in a byte per edge: steps of 0.05 s up to 10 s, then of 10 %.
  // The code for the next lower cost, and that cost in units.
  static uint8_t TurnCode(float seconds);
  static uint32_t TurnCost(uint8_t code);

  static uint64_t Fingerprint(const baldr::GraphTile& tile);
  // What a metric's costs come from: its profiles and Valhalla's version. A file made for others
  // could have bounds above the real costs.
  static uint64_t Costs(const LowerBoundsMetric& metric);

  // The bounds for a metric if there are any for exactly this road graph, else null. A file is
  // opened once per process and stays open.
  static std::shared_ptr<const LowerBoundsFile> Get(const std::string& directory,
                                                    const LowerBoundsMetric& metric,
                                                    baldr::GraphReader& reader,
                                                    const std::function<void()>* interrupt = nullptr);

  ~LowerBoundsFile();
  LowerBoundsFile(const LowerBoundsFile&) = delete;
  LowerBoundsFile& operator=(const LowerBoundsFile&) = delete;

private:
  friend class LowerBounds;
  LowerBoundsFile() = default;
  using Fingerprints = std::unordered_map<uint64_t, uint64_t>; // by tile id, for all profiles
  // What is wrong, or "".
  std::string Open(const std::string& path,
                   const LowerBoundsMetric& metric,
                   baldr::GraphReader& reader,
                   Fingerprints& fingerprints,
                   const std::function<void()>* interrupt);

  // Has the disk fetch a block without waiting for it. Does nothing if it is in memory.
  void Fetch(size_t block) const;

  int fd_ = -1;
  void* map_ = nullptr;
  size_t size_ = 0;
  std::unordered_map<uint64_t, const Tile*> tiles_;
  LowerBoundsTables tables_;
};

// The file for a request's costs, and how much of its costs the request's are at least: less
// than all of them for a bike rider who is faster than the profile.
struct LowerBoundsFit {
  std::shared_ptr<const LowerBoundsFile> file;
  float scale = 1.f;

  explicit operator bool() const {
    return file != nullptr;
  }
};

// At least how much it costs from any node to one end of a route.
class LowerBounds {
public:
  // A node next to that end, and the costs that come on top there.
  struct End {
    baldr::GraphId node;
    float cost;
  };

  explicit operator bool() const {
    return file_ != nullptr;
  }
  void Clear();
  // to: the bounds are for the way to these nodes, else for the way from them.
  void Init(const LowerBoundsFit& fit, bool to, const std::vector<End>& ends);
  // Infinite: there is no way.
  float Get(const baldr::GraphId& node);
  // At least how much it costs to turn into an edge at its start. The bounds count this with the
  // edge. The search backwards from the destination has an edge's cost before it knows the way
  // into it, so it adds this to the bound of the edge's start. Without it, an edge would seem
  // farther from the origin than the ones before it, by the 10 minutes for a border post for
  // example, and the search would settle an edge before it has found the best way to it.
  float Turn(const baldr::GraphId& edge);

  // The cost between the two sets of ends in the empty network, in the file's units.
  // Both searches use the same file and scale, in opposite directions. Zero if disconnected.
  uint32_t Between(const LowerBounds& other) const;
  // A lower bound on the other search's Get(node), from this search's cached cost there.
  float Opposite(const baldr::GraphId& node, uint32_t between);

private:
  static constexpr uint32_t kNone = LowerBoundsFile::kNone;
  static constexpr uint32_t kUnknown = kNone - 1;
  static constexpr uint32_t kFetched = kNone - 2; // unknown too, but its arcs are on their way
  static constexpr uint32_t kPageBits = 10;

  const LowerBoundsFile::Tile* TileOf(const baldr::GraphId& id);
  uint32_t VertexOf(const baldr::GraphId& node);
  uint32_t Evaluate(uint32_t vertex);
  // Everything in the file but the small table of tiles has to be fetched before it is read (see
  // LowerBoundsFile::Open).
  void Fetch(const void* from, size_t bytes);
  void Fetch(const LowerBoundsTables::Span& span) {
    if (span.bytes) {
      Fetch(span.from, span.bytes);
    }
  }
  // The arcs of these vertices and of all that `reach` adds while it looks at them, the whole way
  // up. In rounds, so that the disk has many blocks to fetch at the same time.
  template <typename Reach> void FetchUpwards(std::vector<uint32_t>& vertices, const Reach& reach);
  // use(arc) for each arc of a vertex. An arc leads to a vertex with a lower number. One that
  // doesn't is damaged: it could lead out of the tables, or round in circles.
  template <typename Use> void Arcs(uint32_t vertex, const Use& use) const {
    file_->tables_.Arcs(vertex, [&](const LowerBoundsFile::Arc& arc) {
      if (arc.head < vertex) {
        use(arc);
      }
    });
  }
  uint32_t& Slot(uint32_t vertex);

  std::shared_ptr<const LowerBoundsFile> file_;
  float seconds_per_unit_ = 0.f;
  bool to_ = true;
  const LowerBoundsFile::Tile* last_ = nullptr;
  std::unordered_map<uint32_t, uint32_t> from_ends_;
  std::vector<std::unique_ptr<uint32_t[]>> pages_;
  std::vector<bool> fetched_;     // the file's blocks this request has fetched
  std::vector<uint32_t> upwards_; // Get's, to keep its memory
};

// Finds the file for a request's costs, the first that fits and is there, by the settings in
// thor.lower_bounds:
//   directory        where the files are, none: search without bounds
//   required_beyond  per costing, in meters (as the crow flies, over all stops): a longer route
//                    without bounds would keep a thread and its memory busy for minutes, so it
//                    is refused as too long. The service limits hold for the others.
class LowerBoundsFinder {
public:
  explicit LowerBoundsFinder(const boost::property_tree::ptree& thor);
  // No file: nothing fits, go by the distance.
  LowerBoundsFit Find(const Options& options,
                      baldr::GraphReader& reader,
                      const std::function<void()>* interrupt) const;

private:
  std::string directory_;
  std::unordered_map<int, float> required_beyond_; // by costing type
};

// Both ends of every edge a location snapped to. The search adds a second for each meter to the
// edge, so that has to be in the bounds: with several edges they would be too high or too low
// for some of them otherwise.
std::vector<LowerBounds::End> LowerBoundsEnds(baldr::GraphReader& reader,
                                              const valhalla::Location& location);

} // namespace thor
} // namespace valhalla

#endif // VALHALLA_THOR_LOWER_BOUNDS_H_
