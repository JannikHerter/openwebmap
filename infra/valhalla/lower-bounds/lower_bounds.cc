#include "thor/lower_bounds.h"
#include "baldr/graphtileheader.h"
#include "baldr/rapidjson_utils.h"
#include "exceptions.h"
#include "midgard/logging.h"
#include "midgard/pointll.h"
#include "proto_conversions.h"
#include "sif/dynamiccost.h"
#include "valhalla/valhalla.h"

#include <boost/property_tree/ptree.hpp>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <mutex>
#include <utility>

using namespace valhalla::baldr;

namespace valhalla {
namespace thor {

const std::vector<LowerBoundsMetric>& LowerBoundsMetrics() {
  // The profiles match apps/web/src/directions/travelOptions.ts. valhalla.test.ts compares them.
  // A request gets the first one that fits, so the ones with the higher costs come first.
  // Its file may be missing (a graph built before it had one): then the next one that fits. Trucks
  // stay in the cars' file for that. With only that one they look at twice the roads, as cars are
  // faster on most of them. Bicycles differ more: one file for all four would mean six times.
  static const std::vector<LowerBoundsMetric> metrics = {
      {"truck", true, {{"truck", "{}"}}},
      {"road", true, {{"auto", "{}"}, {"truck", "{}"}, {"motorcycle", "{}"}}},
      {"bicycle-city", false, {{"bicycle", R"({"bicycle_type":"Hybrid"})"}}},
      {"bicycle-electric",
       false,
       {{"bicycle", R"({"bicycle_type":"Hybrid","cycling_speed":22,"use_hills":0.8})"}}},
      {"bicycle-road", false, {{"bicycle", R"({"bicycle_type":"Road","use_roads":0.6})"}}},
      {"bicycle-mountain",
       false,
       {{"bicycle", R"({"bicycle_type":"Mountain","avoid_bad_surfaces":0})"}}},
  };
  return metrics;
}

Costing LowerBoundsCosting(const LowerBoundsProfile& profile) {
  rapidjson::Document doc;
  doc.Parse(profile.options);
  Costing::Type type;
  if (doc.HasParseError() || !Costing_Enum_Parse(profile.costing, &type)) {
    throw std::logic_error("Lower bounds: broken profile " + std::string(profile.options));
  }
  Costing costing;
  google::protobuf::RepeatedPtrField<CodedDescription> warnings;
  sif::ParseCosting(doc, "", &costing, warnings, type);
  return costing;
}

namespace {

// Whether no road and no turn is cheaper with these options than with the profile's.
bool NothingCheaper(const Costing::Options& a, const Costing::Options& profile) {
#define AT_LEAST(option) (a.option() >= profile.option())
#define AT_MOST(option) (a.option() <= profile.option())
#define SAME(option) (a.option() == profile.option())
  return AT_LEAST(maneuver_penalty) && AT_LEAST(destination_only_penalty) && AT_LEAST(gate_cost) &&
         AT_LEAST(gate_penalty) && AT_LEAST(private_access_penalty) && AT_LEAST(toll_booth_cost) &&
         AT_LEAST(toll_booth_penalty) && AT_LEAST(alley_penalty) && AT_LEAST(country_crossing_cost) &&
         AT_LEAST(country_crossing_penalty) && AT_LEAST(ferry_cost) && AT_LEAST(rail_ferry_cost) &&
         AT_LEAST(bike_share_cost) && AT_LEAST(bike_share_penalty) && AT_LEAST(service_penalty) &&
         AT_LEAST(service_factor) && AT_LEAST(alley_factor) && AT_LEAST(low_class_penalty) &&
         AT_LEAST(low_class_factor) && AT_LEAST(steps_factor) && AT_LEAST(speed_penalty_factor) &&
         AT_LEAST(avoid_bad_surfaces) && AT_MOST(use_ferry) && AT_MOST(use_rail_ferry) &&
         AT_MOST(use_highways) && AT_MOST(use_tolls) && AT_MOST(use_tracks) &&
         AT_MOST(use_living_streets) && AT_MOST(use_trails) && AT_MOST(use_hills) &&
         AT_MOST(top_speed) && SAME(use_roads) && SAME(transport_type) && SAME(shortest) &&
         SAME(ignore_oneways) && SAME(ignore_access) && SAME(use_distance) && SAME(use_lit) &&
         SAME(use_curvature) && SAME(fixed_speed) && SAME(hgv_no_access_penalty) &&
         SAME(use_truck_route) && a.cost_factor_edges_size() == 0;
#undef AT_LEAST
#undef AT_MOST
#undef SAME
}

// How much slower or faster than the profile a bike rider may be. The bounds get looser with the
// difference and the search longer: 1.4 times the work at 1.4, but 2.4 times at 0.85, where they
// can't be scaled (apps/web's valhalla.ts and Android's Router.kt know the range too).
constexpr float kSlowestRider = 0.85f, kFastestRider = 1.4f;

// A bike rider's own speed: a road takes a faster one less time, in proportion. Valhalla rounds
// the speed on each road to whole km/h, so a slow stretch can come out a little cheaper than
// that; such stretches are short. 0: too far from the profile.
float Scale(const Costing& costing, const Costing::Options& profile) {
  if (costing.type() != Costing::bicycle) {
    return 1.f;
  }
  const float ratio = costing.options().cycling_speed() / profile.cycling_speed();
  return ratio < kSlowestRider || ratio > kFastestRider ? 0.f : std::min(1.f, 1.f / ratio);
}

LowerBoundsFit FittingFile(const std::string& directory,
                           const Options& options,
                           GraphReader& reader,
                           const std::function<void()>* interrupt) {
  static const auto references = [] {
    std::vector<std::pair<const LowerBoundsMetric*, Costing>> all;
    for (const auto& metric : LowerBoundsMetrics()) {
      for (const auto& profile : metric.profiles) {
        all.emplace_back(&metric, LowerBoundsCosting(profile));
      }
    }
    return all;
  }();

  const auto costing = options.costings().find(options.costing_type());
  if (directory.empty() || costing == options.costings().end() ||
      options.cost_factor_lines_size() > 0) {
    return {};
  }
  for (const auto& [metric, reference] : references) {
    if (reference.type() != options.costing_type() ||
        !NothingCheaper(costing->second.options(), reference.options())) {
      continue;
    }
    if (const auto scale = Scale(costing->second, reference.options()); scale > 0.f) {
      if (auto file = LowerBoundsFile::Get(directory, *metric, reader, interrupt)) {
        return {std::move(file), scale};
      }
    }
  }
  return {};
}

} // namespace

LowerBoundsFinder::LowerBoundsFinder(const boost::property_tree::ptree& thor)
    : directory_(thor.get<std::string>("lower_bounds.directory", "")) {
  const auto required = thor.get_child_optional("lower_bounds.required_beyond");
  if (!required) {
    return;
  }
  for (const auto& [name, distance] : *required) {
    Costing::Type type;
    if (!Costing_Enum_Parse(name, &type)) {
      throw std::runtime_error("lower_bounds.required_beyond: no costing " + name);
    }
    required_beyond_[type] = distance.get_value<float>();
  }
}

LowerBoundsFit LowerBoundsFinder::Find(const Options& options,
                                       GraphReader& reader,
                                       const std::function<void()>* interrupt) const {
  auto fit = FittingFile(directory_, options, reader, interrupt);
  const auto required = required_beyond_.find(options.costing_type());
  if (!fit && required != required_beyond_.end()) {
    double distance = 0;
    for (int i = 1; i < options.locations_size(); ++i) {
      const auto &a = options.locations(i - 1).ll(), &b = options.locations(i).ll();
      distance += midgard::PointLL(a.lng(), a.lat()).Distance({b.lng(), b.lat()});
    }
    if (distance > required->second) {
      throw valhalla_exception_t{154, std::to_string(static_cast<int>(required->second)) +
                                          " meters without lower bounds for these options"};
    }
  }
  return fit;
}

std::vector<LowerBounds::End> LowerBoundsEnds(GraphReader& reader,
                                              const valhalla::Location& location) {
  std::vector<LowerBounds::End> ends;
  graph_tile_ptr tile;
  for (const auto& edge : location.correlation().edges()) {
    const GraphId id(edge.graph_id());
    const auto cost = static_cast<float>(edge.distance());
    if (const auto* directed_edge = reader.directededge(id, tile)) {
      ends.push_back({directed_edge->endnode(), cost});
    }
    if (const auto* opposing = reader.GetOpposingEdge(id)) {
      ends.push_back({opposing->endnode(), cost});
    }
  }
  return ends;
}

namespace {

const std::array<uint32_t, 256>& TurnCosts() {
  static const auto costs = [] {
    std::array<uint32_t, 256> all;
    double seconds = 0;
    for (size_t code = 0; code < all.size(); ++code) {
      all[code] = static_cast<uint32_t>(seconds * LowerBoundsFile::kUnitsPerSecond + 0.5);
      seconds = code < 200 ? (code + 1) * 0.05 : seconds * 1.1;
    }
    return all;
  }();
  return costs;
}

} // namespace

uint8_t LowerBoundsFile::TurnCode(float seconds) {
  const auto& costs = TurnCosts();
  const auto units = static_cast<uint32_t>(std::clamp(seconds, 0.f, 1e6f) * kUnitsPerSecond);
  return std::upper_bound(costs.begin(), costs.end(), units) - costs.begin() - 1;
}

uint32_t LowerBoundsFile::TurnCost(uint8_t code) {
  return TurnCosts()[code];
}

uint64_t LowerBoundsFile::Fingerprint(const GraphTile& tile) {
  const auto* header = tile.header();
  uint64_t hash = 0xcbf29ce484222325;
  for (const uint64_t value :
       {header->graphid().value, header->dataset_id(), static_cast<uint64_t>(header->nodecount()),
        static_cast<uint64_t>(header->directededgecount()),
        static_cast<uint64_t>(header->date_created()), static_cast<uint64_t>(header->end_offset())}) {
    hash = (hash ^ value) * 0x100000001b3;
    hash ^= hash >> 29;
  }
  return hash;
}

uint64_t LowerBoundsFile::Costs(const LowerBoundsMetric& metric) {
  std::string all = std::to_string(VALHALLA_VERSION_MAJOR) + "." +
                    std::to_string(VALHALLA_VERSION_MINOR) + "." +
                    std::to_string(VALHALLA_VERSION_PATCH) + " " + metric.name;
  for (const auto& profile : metric.profiles) {
    all += std::string(" ") + profile.costing + profile.options;
  }
  uint64_t hash = 0xcbf29ce484222325;
  for (const unsigned char c : all) {
    hash = (hash ^ c) * 0x100000001b3;
  }
  return hash;
}

std::shared_ptr<const LowerBoundsFile> LowerBoundsFile::Get(const std::string& directory,
                                                            const LowerBoundsMetric& metric,
                                                            GraphReader& reader,
                                                            const std::function<void()>* interrupt) {
  // The graph is fixed for the life of the router. Remember both the files we can use
  // and those we refused (null), just as long as the graph's tile fingerprints.
  struct Graph {
    std::unordered_map<std::string, std::shared_ptr<const LowerBoundsFile>> files;
    std::timed_mutex opening;
    Fingerprints fingerprints;
  };
  static std::mutex mutex;
  static std::unordered_map<std::string, Graph> graphs;
  const std::string path = directory + "/" + metric.name + ".bounds";
  std::unique_lock lookup(mutex);
  auto& graph = graphs[reader.GetTileSetLocation()];
  if (const auto known = graph.files.find(path); known != graph.files.end()) {
    return known->second;
  }
  lookup.unlock();

  // One worker checks the graph at a time. Already open files never wait for disk reads.
  // A request can go away while waiting, or while checking the tiles in Open.
  std::unique_lock opening(graph.opening, std::defer_lock);
  while (!opening.try_lock_for(std::chrono::milliseconds(20))) {
    if (interrupt) {
      (*interrupt)();
    }
  }
  if (interrupt) {
    (*interrupt)();
  }
  // Another worker may have opened this very file while we waited.
  if (const auto known = graph.files.find(path); known != graph.files.end()) {
    return known->second;
  }
  std::shared_ptr<LowerBoundsFile> file(new LowerBoundsFile());
  const auto problem = file->Open(path, metric, reader, graph.fingerprints, interrupt);
  if (problem.empty()) {
    LOG_INFO("Lower bounds " + path + ": " + std::to_string(file->tables_.header->vertices) + " vertices" +
             (file->tables_.packed ? ", packed" : ""));
  } else {
    LOG_WARN("No lower bounds, long routes will be slow if no other file fits: " + path + " " + problem);
    file.reset();
  }
  // Read under either lock, insert under both. An interrupted Open leaves no entry.
  lookup.lock();
  return graph.files[path] = file;
}

LowerBoundsFile::~LowerBoundsFile() {
  if (map_) {
    munmap(map_, size_);
  }
  if (fd_ >= 0) {
    close(fd_);
  }
}

std::string LowerBoundsFile::Open(const std::string& path,
                                  const LowerBoundsMetric& metric,
                                  GraphReader& reader,
                                  Fingerprints& fingerprints,
                                  const std::function<void()>* interrupt) {
  fd_ = open(path.c_str(), O_RDONLY | O_CLOEXEC);
  if (fd_ < 0) {
    return "can't be opened";
  }
  struct stat info{};
  if (fstat(fd_, &info) == 0 && static_cast<size_t>(info.st_size) >= sizeof(Header)) {
    size_ = info.st_size;
    map_ = mmap(nullptr, size_, PROT_READ, MAP_SHARED, fd_, 0);
    if (map_ == MAP_FAILED) {
      map_ = nullptr;
    }
  }
  if (!map_) {
    return "can't be mapped";
  }
  // A query reads a few arcs here and there. The kernel would read 128 KB around each of them and
  // fill the memory with others. MADV_RANDOM turns that off, but the kernel then also takes these
  // pages for ones that nobody reads twice, and drops them first when memory is short. So the
  // queries fetch small blocks themselves before they read them (LowerBounds::Fetch).

  if (const std::string problem = tables_.Open(map_, size_); !problem.empty()) {
    return problem;
  }
  const auto* header = tables_.header;
  if (header->costs != Costs(metric)) {
    return "was made for other costs";
  }

  // Every file has its own costs but the same road graph. Check every fingerprint, reading
  // a tile only once even if the request that read it was interrupted.
  tiles_.reserve(header->tiles);
  fingerprints.reserve(header->tiles);
  constexpr uint64_t kBatch = 64;
  for (uint64_t first = 0; first < header->tiles; first += kBatch) {
    const auto end = std::min(first + kBatch, header->tiles);
    // A tile can take several MB. Ask for just the pages with these headers at once,
    // before waiting for any of them (the container's warm-up may not have got to them).
    for (auto i = first; i != end; ++i) {
      const auto id = tables_.tiles[i].id;
      if (!fingerprints.contains(id)) {
        reader.PrefetchGraphTileHeader(GraphId(id));
      }
    }
    for (auto i = first; i != end; ++i) {
      const auto& tile = tables_.tiles[i];
      auto known = fingerprints.find(tile.id);
      if (known == fingerprints.end()) {
        const auto graph_tile = reader.GetGraphTile(GraphId(tile.id));
        if (!graph_tile) {
          return "belongs to another road graph";
        }
        known = fingerprints.emplace(tile.id, Fingerprint(*graph_tile)).first;
      }
      if (known->second != tile.fingerprint) {
        return "belongs to another road graph";
      }
      tiles_.emplace(tile.id, &tile);
    }
    if (interrupt) {
      (*interrupt)();
    }
  }
  return "";
}

namespace {
// 32 KB: a route soon needs the arcs of the vertices around too, and a disk takes hardly longer
// for eight pages than for one.
constexpr uint32_t kBlockBits = 15;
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
  const auto& tables = file_->tables_;
  for (size_t next = 0; next < vertices.size();) {
    const auto last = vertices.size();
    for (auto i = next; i < last; ++i) {
      Fetch(tables.ArcIndex(vertices[i]));
    }
    for (auto i = next; i < last; ++i) {
      Fetch(tables.ArcData(vertices[i]));
    }
    for (; next < last; ++next) {
      Arcs(vertices[next], [&](const LowerBoundsFile::Arc& arc) {
        if (reach(arc)) {
          vertices.push_back(arc.head);
        }
      });
    }
  }
}

void LowerBounds::Clear() {
  file_.reset();
  last_ = nullptr;
  from_ends_.clear();
  pages_.clear();
  fetched_.clear();
}

void LowerBounds::Init(const LowerBoundsFit& fit, bool to, const std::vector<End>& ends) {
  Clear();
  file_ = fit.file;
  seconds_per_unit_ = fit.scale / LowerBoundsFile::kUnitsPerSecond;
  to_ = to;
  pages_.resize((file_->tables_.header->vertices >> kPageBits) + 1);
  fetched_.resize((file_->size_ >> kBlockBits) + 1);

  // The search space upwards from the ends, against the direction of travel for the way to them.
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
  FetchUpwards(found, [&](const LowerBoundsFile::Arc& arc) {
    return weight(arc) != kNone && from_ends_.emplace(arc.head, kNone).second;
  });
  // An arc leads to a vertex with a lower number, so from the highest one down each vertex has its
  // cost when its arcs are looked at.
  std::sort(found.begin(), found.end(), std::greater<uint32_t>());
  for (const auto vertex : found) {
    const auto cost = from_ends_[vertex];
    Arcs(vertex, [&](const LowerBoundsFile::Arc& arc) {
      if (weight(arc) != kNone) {
        auto& reached = from_ends_[arc.head];
        reached = std::min(reached, cost + weight(arc));
      }
    });
  }
}

// A cheapest path in the hierarchy goes up from both ends to a common vertex.
uint32_t LowerBounds::Between(const LowerBounds& other) const {
  uint64_t best = kNone;
  for (const auto& [vertex, cost] : from_ends_) {
    const auto it = other.from_ends_.find(vertex);
    if (it != other.from_ends_.end()) {
      best = std::min(best, uint64_t{cost} + it->second);
    }
  }
  return best == kNone ? 0 : static_cast<uint32_t>(best);
}

float LowerBounds::Opposite(const GraphId& node, uint32_t between) {
  const auto vertex = VertexOf(node);
  if (vertex == kNone) {
    return 0.f;
  }
  // Going via this node can't be cheaper than the best way between the ends. Subtract
  // the part we already know in integer units, before rounding to seconds.
  const auto cost = Slot(vertex);
  return cost < kFetched && cost < between ? (between - cost) * seconds_per_unit_ : 0.f;
}

float LowerBounds::Get(const GraphId& node) {
  const auto vertex = VertexOf(node);
  if (vertex == kNone) {
    return std::numeric_limits<float>::infinity();
  }
  if (Slot(vertex) == kUnknown) {
    Slot(vertex) = kFetched;
    upwards_.assign(1, vertex);
    FetchUpwards(upwards_, [this](const LowerBoundsFile::Arc& arc) {
      if ((to_ ? arc.out : arc.in) == kNone || Slot(arc.head) != kUnknown) {
        return false;
      }
      Slot(arc.head) = kFetched;
      return true;
    });
  }
  const auto cost = Evaluate(vertex);
  return cost == kNone ? std::numeric_limits<float>::infinity() : cost * seconds_per_unit_;
}

float LowerBounds::Turn(const GraphId& edge) {
  const auto* tile = TileOf(edge);
  if (!tile || edge.id() >= tile->edges) {
    return 0.f;
  }
  const auto* turn = file_->tables_.turns + tile->first_edge + edge.id();
  Fetch(turn, sizeof(*turn));
  return LowerBoundsFile::TurnCost(*turn) * seconds_per_unit_;
}

const LowerBoundsFile::Tile* LowerBounds::TileOf(const GraphId& id) {
  const auto base = id.tile_base().value;
  if (!last_ || last_->id != base) {
    const auto found = file_->tiles_.find(base);
    if (found == file_->tiles_.end()) {
      return nullptr;
    }
    last_ = found->second;
  }
  return last_;
}

uint32_t LowerBounds::VertexOf(const GraphId& node) {
  const auto* tile = TileOf(node);
  if (!tile || node.id() >= tile->nodes) {
    return kNone;
  }
  const auto n = tile->first_node + node.id();
  Fetch(file_->tables_.NodeIndex(n));
  Fetch(file_->tables_.NodeData(n));
  const auto vertex = file_->tables_.Vertex(n);
  return vertex < file_->tables_.header->vertices ? vertex : kNone;
}

uint32_t& LowerBounds::Slot(uint32_t vertex) {
  auto& page = pages_[vertex >> kPageBits];
  if (!page) {
    page.reset(new uint32_t[1u << kPageBits]);
    std::fill_n(page.get(), 1u << kPageBits, kUnknown);
  }
  return page[vertex & ((1u << kPageBits) - 1)];
}

// The cheapest way goes up the hierarchy and down again: from here to a later vertex and on from
// there, or straight down to the end. Each vertex is computed once per request.
uint32_t LowerBounds::Evaluate(uint32_t vertex) {
  auto& slot = Slot(vertex);
  if (slot != kUnknown && slot != kFetched) {
    return slot;
  }
  const auto end = from_ends_.find(vertex);
  uint32_t best = end == from_ends_.end() ? kNone : end->second;
  Arcs(vertex, [&](const LowerBoundsFile::Arc& arc) {
    const auto weight = to_ ? arc.out : arc.in;
    if (weight >= best) {
      return; // also when closed in that direction
    }
    const auto rest = Evaluate(arc.head);
    if (rest != kNone && rest + weight < best) {
      best = rest + weight;
    }
  });
  return slot = best;
}

} // namespace thor
} // namespace valhalla
