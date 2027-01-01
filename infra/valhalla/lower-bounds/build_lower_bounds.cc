// valhalla_build_lower_bounds [--check] <valhalla.json> <output directory> [threads] [metric…]
//
// Writes <metric>.bounds for a finished road graph: the contraction hierarchy lower_bounds.cc
// asks for the least cost from a node to the end of a route.
//
// 1. The road network as Valhalla's search sees it, without what a request changes: a node's
//    copies on the hierarchy levels are one vertex, an edge costs what its costing says without
//    traffic, plus the cheapest turn into it.
// 2. Contraction: vertices are taken out one after the other, unimportant ones first, and a
//    shortcut replaces a way through a vertex where it is the cheapest one. It starts inside the
//    0.25° cells of Valhalla's grid, all of them at once, where only the vertices with roads to
//    other cells have to stay, then goes on in 1° and 4° cells and at last with what is left.
//
// The arrays that grow with the graph are in files of the output directory, deleted when it is
// done: the kernel can write them out when memory is short.
//
// --check compares the bounds to some random places with the road network they were made from.

#include "baldr/graphreader.h"
#include "baldr/rapidjson_utils.h"
#include "baldr/tilehierarchy.h"
#include "sif/costfactory.h"
#include "sif/edgelabel.h"
#include "thor/lower_bounds.h"

#include <boost/property_tree/ptree.hpp>
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <functional>
#include <iostream>
#include <mutex>
#include <queue>
#include <random>
#include <thread>

using namespace valhalla;
using namespace valhalla::baldr;
using namespace valhalla::thor;

namespace {

constexpr uint32_t kNone = LowerBoundsFile::kNone;
using UpArc = LowerBoundsFile::Arc;

struct Arc {
  uint32_t head, weight;
};

std::string scratch_directory;
int thread_count = 2;

[[noreturn]] void Fail(const std::string& what) {
  std::cerr << "Lower bounds: " << what << "\n";
  std::exit(1);
}

// Fixed-size array in a deleted file: its pages go to the disk when memory is short.
template <class T> class Array {
public:
  Array() = default;
  explicit Array(size_t size, bool ones = false) : size_(size) {
    if (!size) {
      return;
    }
    std::string name = scratch_directory + "/bounds-XXXXXX";
    const int fd = mkstemp(name.data());
    if (fd < 0 || unlink(name.c_str()) != 0 || ftruncate(fd, size * sizeof(T)) != 0) {
      Fail("no scratch file in " + scratch_directory);
    }
    void* map = mmap(nullptr, size * sizeof(T), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (map == MAP_FAILED) {
      Fail("can't map a scratch file");
    }
    data_ = static_cast<T*>(map);
    if (ones) {
      memset(static_cast<void*>(data_), 0xff, size * sizeof(T));
    }
  }
  Array(Array&& other) noexcept {
    *this = std::move(other);
  }
  Array& operator=(Array&& other) noexcept {
    std::swap(data_, other.data_);
    std::swap(size_, other.size_);
    return *this;
  }
  ~Array() {
    if (data_) {
      munmap(static_cast<void*>(data_), size_ * sizeof(T));
    }
  }
  T& operator[](size_t i) {
    return data_[i];
  }
  const T& operator[](size_t i) const {
    return data_[i];
  }
  T* begin() {
    return data_;
  }
  const T* begin() const {
    return data_;
  }
  size_t size() const {
    return size_;
  }

private:
  T* data_ = nullptr;
  size_t size_ = 0;
};

// Runs work(i, thread) for every i below count on all threads.
void Parallel(size_t count, const std::function<void(size_t, int)>& work) {
  std::atomic<size_t> next{0};
  std::vector<std::thread> threads;
  for (int t = 0; t < thread_count; ++t) {
    threads.emplace_back([&, t] {
      for (size_t i; (i = next++) < count;) {
        work(i, t);
      }
    });
  }
  for (auto& thread : threads) {
    thread.join();
  }
}

// ---------------------------------------------------------------- the road network

struct Metric {
  explicit Metric(const LowerBoundsMetric& metric)
      : source(metric), name(metric.name), shortcuts(metric.shortcuts) {
    for (const auto& profile : metric.profiles) {
      costings.push_back(sif::CostFactory{}.Create(LowerBoundsCosting(profile)));
      access |= costings.back()->access_mode();
    }
  }
  // Whether the search could ever take this edge.
  bool Has(const DirectedEdge* edge) const {
    return (edge->forwardaccess() & access) && !edge->IsTransitLine() && !edge->bss_connection() &&
           (shortcuts || !edge->is_shortcut());
  }

  const LowerBoundsMetric& source;
  std::string name;
  bool shortcuts;
  std::vector<sif::cost_ptr_t> costings;
  uint32_t access = 0;
};

// Reading the graph takes longer than anything else where it doesn't fit into the memory, so one
// look at it has to be enough for what all metrics need to know in advance.
struct Nodes {
  std::vector<GraphId> tiles;
  std::vector<uint64_t> first;      // of a tile's nodes in the arrays, one more at the end
  std::vector<uint64_t> first_edge; // of its edges, one more at the end
  std::unordered_map<uint64_t, size_t> tile_index;
  Array<uint32_t> twin; // the node's copy on the highest hierarchy level it is on
  Array<uint32_t> cell; // on Valhalla's local level (0.25°)
  // per metric and node: its edges, and whether it has any in either direction
  std::vector<Array<uint8_t>> edges;
  std::vector<Array<uint8_t>> used;

  uint32_t Index(const GraphId& node) const {
    const auto tile = tile_index.find(node.tile_base().value);
    return tile == tile_index.end() ? kNone : first[tile->second] + node.id();
  }
};

using Readers = std::vector<std::unique_ptr<GraphReader>>;

Nodes ReadNodes(Readers& readers, const std::vector<Metric>& metrics) {
  Nodes nodes;
  for (const auto& tile : readers[0]->GetTileSet()) {
    if (tile.level() < 3) {
      nodes.tiles.push_back(tile);
    }
  }
  std::sort(nodes.tiles.begin(), nodes.tiles.end()); // by level first
  uint64_t count = 0, edges = 0;
  for (size_t i = 0; i < nodes.tiles.size(); ++i) {
    nodes.tile_index[nodes.tiles[i].value] = i;
    nodes.first.push_back(count);
    nodes.first_edge.push_back(edges);
    const auto tile = readers[0]->GetGraphTile(nodes.tiles[i]);
    count += tile->header()->nodecount();
    edges += tile->header()->directededgecount();
  }
  nodes.first.push_back(count);
  nodes.first_edge.push_back(edges);
  if (!count || count >= kNone) {
    Fail(std::to_string(count) + " nodes");
  }
  nodes.twin = Array<uint32_t>(count);
  nodes.cell = Array<uint32_t>(count);
  for (size_t m = 0; m < metrics.size(); ++m) {
    nodes.edges.emplace_back(count);
    nodes.used.emplace_back(count);
  }
  Parallel(nodes.tiles.size(), [&](size_t t, int thread) {
    if (readers[thread]->OverCommitted()) {
      readers[thread]->Trim();
    }
    const auto tile = readers[thread]->GetGraphTile(nodes.tiles[t]);
    const auto& grid = TileHierarchy::levels()[2].tiles;
    for (uint32_t i = 0; i < tile->header()->nodecount(); ++i) {
      const auto* node = tile->node(i);
      uint32_t twin = nodes.first[t] + i;
      const auto* transition =
          node->transition_count() ? tile->transition(node->transition_index()) : nullptr;
      for (uint32_t k = 0; k < node->transition_count(); ++k) {
        twin = std::min(twin, nodes.Index(transition[k].endnode()));
      }
      nodes.twin[nodes.first[t] + i] = twin;
      nodes.cell[nodes.first[t] + i] = grid.TileId(node->latlng(tile->header()->base_ll()));
      for (size_t m = 0; m < metrics.size(); ++m) {
        uint8_t edges = 0, reversed = 0;
        for (uint32_t k = 0; k < node->edge_count(); ++k) {
          const auto* edge = tile->directededge(node->edge_index() + k);
          edges += metrics[m].Has(edge);
          reversed |= (edge->reverseaccess() & metrics[m].access) != 0;
        }
        nodes.edges[m][nodes.first[t] + i] = edges;
        nodes.used[m][nodes.first[t] + i] = edges > 0 || reversed;
      }
    }
  });
  return nodes;
}

// What it costs at least to turn into an edge at its start, whichever way one comes.
class CheapestTurn {
public:
  CheapestTurn(const sif::cost_ptr_t& costing) : costing_(*costing) {
  }
  // the edges that leave the node on any level, as the way in
  void SetNode(GraphReader& reader, const NodeInfo* node, const graph_tile_ptr& tile) {
    arrivals_.clear();
    Add(node, tile);
    const auto* transition =
        node->transition_count() ? tile->transition(node->transition_index()) : nullptr;
    for (uint32_t k = 0; k < node->transition_count(); ++k) {
      if (const auto other = reader.GetGraphTile(transition[k].endnode())) {
        Add(other->node(transition[k].endnode()), other);
      }
    }
  }
  float operator()(const NodeInfo* node, const DirectedEdge* edge, const graph_tile_ptr& tile) const {
    float least = std::numeric_limits<float>::max();
    for (const auto& arrival : arrivals_) {
      for (const bool measured_speed : {false, true}) {
        least = std::min(least, costing_
                                    .TransitionCostReverse(arrival.localedgeidx(), node, &arrival,
                                                           edge, no_label_, tile, {}, measured_speed,
                                                           sif::InternalTurn::kNoTurn, false)
                                    .cost);
      }
    }
    return arrivals_.empty() ? 0.f : std::max(least, 0.f);
  }

private:
  void Add(const NodeInfo* node, const graph_tile_ptr& tile) {
    for (uint32_t k = 0; k < node->edge_count(); ++k) {
      const auto* edge = tile->directededge(node->edge_index() + k);
      if (edge->is_shortcut() || !(edge->reverseaccess() & costing_.access_mode())) {
        continue;
      }
      // The opposing edge is that road in the direction of travel. What may differ between the
      // directions counts as the cheaper one.
      DirectedEdge arrival = *edge;
      arrival.set_opp_local_idx(edge->localedgeidx());
      arrival.set_toll(true);
      arrival.set_dest_only(true);
      arrivals_.push_back(arrival);
    }
  }
  const sif::DynamicCost& costing_;
  sif::EdgeLabel no_label_;
  std::vector<DirectedEdge> arrivals_;
};

// ---------------------------------------------------------------- contraction

// The part of the network that isn't contracted yet, its vertices in the order of the cells.
struct Network {
  Array<uint32_t> id;    // of a vertex in the whole network
  Array<uint32_t> first; // of its arcs, one more at the end
  Array<Arc> arcs;

  Network Copy() const {
    Network copy{Array<uint32_t>(id.size()), Array<uint32_t>(first.size()), Array<Arc>(arcs.size())};
    std::copy_n(id.begin(), id.size(), copy.id.begin());
    std::copy_n(first.begin(), first.size(), copy.first.begin());
    std::copy_n(arcs.begin(), arcs.size(), copy.arcs.begin());
    return copy;
  }
};

// What a cell's contraction found, one after the other in a scratch file.
class Results {
public:
  struct Block {
    uint64_t offset;
    uint32_t vertices, arcs;
  };
  Results() {
    std::string name = scratch_directory + "/bounds-XXXXXX";
    fd_ = mkstemp(name.data());
    if (fd_ < 0 || unlink(name.c_str()) != 0) {
      Fail("no scratch file in " + scratch_directory);
    }
  }
  ~Results() {
    if (map_) {
      munmap(map_, size_);
    }
    close(fd_);
  }
  // vertices in the order of the final file, each with the end of its arcs
  Block Write(const std::vector<uint32_t>& vertices,
              const std::vector<uint32_t>& ends,
              const std::vector<UpArc>& arcs) {
    const uint64_t bytes = vertices.size() * 8 + arcs.size() * sizeof(UpArc);
    const uint64_t offset = size_.fetch_add(bytes);
    Put(vertices.data(), vertices.size() * 4, offset);
    Put(ends.data(), ends.size() * 4, offset + vertices.size() * 4);
    Put(arcs.data(), arcs.size() * sizeof(UpArc), offset + vertices.size() * 8);
    return {offset, static_cast<uint32_t>(vertices.size()), static_cast<uint32_t>(arcs.size())};
  }
  const uint32_t* Read(const Block& block) {
    if (!map_) {
      map_ = static_cast<char*>(mmap(nullptr, size_, PROT_READ, MAP_SHARED, fd_, 0));
      if (map_ == MAP_FAILED) {
        Fail("can't map the results");
      }
    }
    return reinterpret_cast<const uint32_t*>(map_ + block.offset);
  }

private:
  void Put(const void* data, size_t bytes, uint64_t offset) {
    const char* from = static_cast<const char*>(data);
    while (bytes > 0) {
      const auto written = pwrite(fd_, from, bytes, offset);
      if (written <= 0) {
        Fail("the disk is full");
      }
      from += written;
      offset += written;
      bytes -= written;
    }
  }
  int fd_ = -1;
  std::atomic<uint64_t> size_{0};
  char* map_ = nullptr;
};

// How far a step goes. A vertex whose removal would add too many shortcuts stays for the next one.
struct Step {
  uint32_t cell_size;    // in 0.25° cells
  uint32_t max_growth;   // arcs more than before
  uint32_t max_pairs;    // ways through the vertex to look at
  uint32_t search_limit; // vertices to look at for a way around it
};
constexpr uint32_t kNoLimit = kNone;
constexpr Step kSteps[] = {{1, 4, 150, 60},
                           {4, 12, 400, 100},
                           {16, 40, 1500, 200},
                           {kNoLimit, kNoLimit, kNoLimit, 500}};

class CellContraction {
public:
  std::vector<uint32_t> vertices, ends; // contracted, in the order it happened
  std::vector<UpArc> up;
  std::vector<uint32_t> rest;                    // the vertices that stay
  std::vector<std::pair<uint32_t, Arc>> between; // and the arcs between them

  void Run(const Network& network, uint32_t begin, uint32_t end, const Step& step) {
    const uint32_t size = end - begin;
    arcs_.assign(size, {});
    cost_.assign(size, 0);
    seen_.assign(size, 0);
    round_ = 0;
    std::vector<char> border(size), gone(size);
    for (uint32_t v = 0; v < size; ++v) {
      for (auto k = network.first[begin + v]; k < network.first[begin + v + 1]; ++k) {
        const auto& arc = network.arcs[k];
        if (arc.head == kNone || arc.head == begin + v) {
          continue; // ends outside the graph or where it starts
        }
        if (arc.head < begin || arc.head >= end) {
          border[v] = 1; // its head knows the other way round from border_heads
          between.push_back({begin + v, arc});
        } else {
          Connect(v, arc.head - begin, arc.weight);
        }
      }
    }
    for (uint32_t v = 0; v < size; ++v) {
      border[v] |= (*arrives_from_outside)[begin + v];
    }

    std::vector<uint32_t> depth(size);
    std::vector<int64_t> priority(size, kStays);
    using Entry = std::pair<int64_t, uint32_t>;
    std::priority_queue<Entry, std::vector<Entry>, std::greater<Entry>> queue;
    const auto rate = [&](uint32_t v) {
      priority[v] = kStays;
      uint32_t in = 0, out = 0;
      for (const auto& arc : arcs_[v]) {
        in += arc.in != kNone;
        out += arc.out != kNone;
      }
      if (static_cast<uint64_t>(in) * out > step.max_pairs) {
        return;
      }
      const int64_t growth = 2 * static_cast<int64_t>(Shortcuts(v, step, false)) - in - out;
      if (step.max_growth == kNoLimit || growth <= step.max_growth) {
        priority[v] = 4 * growth + 2 * depth[v];
        queue.emplace(priority[v], v);
      }
    };
    for (uint32_t v = 0; v < size; ++v) {
      if (!border[v]) {
        rate(v);
      }
    }
    while (!queue.empty()) {
      const auto [value, v] = queue.top();
      queue.pop();
      if (gone[v] || value != priority[v]) {
        continue;
      }
      if (step.max_growth == kNoLimit) {
        // What is left at last is dense, a look at all neighbours after each vertex would take
        // longer than everything before: look again only when it is a vertex's turn.
        rate(v);
        if (priority[v] > value && queue.top().first < priority[v]) {
          continue;
        }
      }
      Shortcuts(v, step, true);
      gone[v] = 1;
      vertices.push_back(begin + v);
      for (const auto& arc : arcs_[v]) {
        up.push_back({begin + arc.head, arc.out, arc.in});
        auto& back = arcs_[arc.head];
        const auto it =
            std::find_if(back.begin(), back.end(), [v = v](const auto& a) { return a.head == v; });
        *it = back.back();
        back.pop_back();
      }
      ends.push_back(up.size());
      const auto neighbours = std::move(arcs_[v]);
      for (const auto& arc : neighbours) {
        depth[arc.head] = std::max(depth[arc.head], depth[v] + 1);
        if (!border[arc.head] && step.max_growth != kNoLimit) {
          rate(arc.head);
        }
      }
    }
    for (uint32_t v = 0; v < size; ++v) {
      if (!gone[v]) {
        rest.push_back(begin + v);
        for (const auto& arc : arcs_[v]) {
          if (arc.out != kNone) {
            between.push_back({begin + v, {begin + arc.head, arc.out}});
          }
        }
      }
    }
  }

  const Array<uint8_t>* arrives_from_outside = nullptr;

private:
  static constexpr int64_t kStays = std::numeric_limits<int64_t>::max();

  static void Put(std::vector<UpArc>& arcs, uint32_t head, uint32_t out, uint32_t in) {
    for (auto& arc : arcs) {
      if (arc.head == head) {
        arc.out = std::min(arc.out, out);
        arc.in = std::min(arc.in, in);
        return;
      }
    }
    arcs.push_back({head, out, in});
  }
  void Connect(uint32_t from, uint32_t to, uint32_t weight) {
    Put(arcs_[from], to, weight, kNone);
    Put(arcs_[to], from, kNone, weight);
  }
  // The shortcuts it takes to do without a vertex.
  uint32_t Shortcuts(uint32_t v, const Step& step, bool insert) {
    uint32_t count = 0;
    added_.clear();
    for (const auto& in : arcs_[v]) {
      if (in.in == kNone) {
        continue;
      }
      uint32_t farthest = 0;
      for (const auto& out : arcs_[v]) {
        if (out.out != kNone && out.head != in.head) {
          farthest = std::max(farthest, in.in + out.out);
        }
      }
      if (!farthest) {
        continue;
      }
      SearchAround(in.head, v, farthest, step.search_limit);
      for (const auto& out : arcs_[v]) {
        if (out.out == kNone || out.head == in.head) {
          continue;
        }
        const auto through = in.in + out.out;
        if (seen_[out.head] != round_ || cost_[out.head] > through) {
          ++count;
          if (insert) {
            added_.push_back({in.head, {out.head, through}});
          }
        }
      }
    }
    for (const auto& [from, arc] : added_) {
      Connect(from, arc.head, arc.weight);
    }
    return count;
  }
  void SearchAround(uint32_t from, uint32_t avoid, uint32_t farthest, uint32_t limit) {
    ++round_;
    heap_.clear();
    const auto push = [&](uint32_t v, uint32_t cost) {
      if (seen_[v] == round_ && cost_[v] <= cost) {
        return;
      }
      seen_[v] = round_;
      cost_[v] = cost;
      heap_.push_back({cost, v});
      std::push_heap(heap_.begin(), heap_.end(), std::greater<>());
    };
    push(from, 0);
    for (uint32_t settled = 0; !heap_.empty() && settled < limit;) {
      const auto [cost, v] = heap_.front();
      if (cost > farthest) {
        break;
      }
      std::pop_heap(heap_.begin(), heap_.end(), std::greater<>());
      heap_.pop_back();
      if (cost > cost_[v]) {
        continue;
      }
      ++settled;
      for (const auto& arc : arcs_[v]) {
        if (arc.out != kNone && arc.head != avoid && cost + arc.out <= farthest) {
          push(arc.head, cost + arc.out);
        }
      }
    }
  }

  std::vector<std::vector<UpArc>> arcs_;
  std::vector<uint32_t> cost_, seen_;
  uint32_t round_ = 0;
  std::vector<std::pair<uint32_t, uint32_t>> heap_;
  std::vector<std::pair<uint32_t, Arc>> added_;
};

// ---------------------------------------------------------------- one metric

// --check opens the files as requests do, once with a cancellation and then one after
// another. Count the tiles read for this check alone, across all the metrics.
class CheckReader final : public GraphReader {
public:
  using GraphReader::GraphReader;

  graph_tile_ptr GetGraphTile(const GraphId& id) override {
    ++reads;
    return GraphReader::GetGraphTile(id);
  }

  size_t reads = 0;
};

class Builder {
public:
  Builder(const Metric& metric,
          Readers& readers,
          const Nodes& nodes,
          const Array<uint8_t>& edges,
          const Array<uint8_t>& used)
      : metric_(metric), readers_(readers), nodes_(nodes), edges_(edges), used_(used),
        start_(std::chrono::steady_clock::now()) {
  }

  void Build(const std::string& directory, CheckReader* check) {
    const auto path = directory + "/" + metric_.name + ".bounds";
    auto network = ReadNetwork();
    Network whole;
    if (check) {
      whole = network.Copy();
    }
    std::vector<std::vector<Results::Block>> blocks;
    for (const auto& step : kSteps) {
      blocks.push_back(Contract(network, step));
    }
    if (network.id.size()) {
      Fail("vertices left over");
    }
    Write(path, blocks);
    if (check) {
      Check(directory, whole, *check);
    }
  }

private:
  void Log(const std::string& what) const {
    const std::chrono::duration<double> passed = std::chrono::steady_clock::now() - start_;
    fprintf(stderr, "%s %6.0f s  %s\n", metric_.name.c_str(), passed.count(), what.c_str());
  }

  // What an edge costs at least, with the cheapest turn into it.
  uint32_t Weight(const GraphId& id,
                  const NodeInfo* node,
                  const DirectedEdge* edge,
                  const graph_tile_ptr& tile,
                  const std::vector<CheapestTurn>& turns,
                  uint8_t& turn) const {
    const auto any_time = TimeInfo::invalid();
    float least = std::numeric_limits<float>::max(), least_turn = least;
    for (size_t p = 0; p < metric_.costings.size(); ++p) {
      if (edge->forwardaccess() & metric_.costings[p]->access_mode()) {
        uint8_t flow_sources;
        least = std::min(least,
                         metric_.costings[p]->EdgeCost(edge, id, tile, any_time, flow_sources).cost);
        least_turn = std::min(least_turn, turns[p](node, edge, tile));
      }
    }
    // rounded down; 0 would be a way without a cost, which is fine for a lower bound
    turn = LowerBoundsFile::TurnCode(least_turn);
    return static_cast<uint32_t>(
               std::min(std::max(least, 0.f) * LowerBoundsFile::kUnitsPerSecond, 1e9f)) +
           LowerBoundsFile::TurnCost(turn);
  }

  Network ReadNetwork() {
    const auto node_count = nodes_.twin.size();
    // the vertices in use, in the order of the largest cells, of the smaller ones in them, …
    Array<uint8_t> used(node_count);
    for (size_t n = 0; n < node_count; ++n) {
      used[nodes_.twin[n]] |= used_[n];
    }
    const auto& grid = TileHierarchy::levels()[2].tiles;
    columns_ = grid.ncolumns();
    std::vector<uint32_t> in_cell(grid.TileCount());
    for (size_t n = 0; n < node_count; ++n) {
      in_cell[nodes_.cell[n]] += used[n];
    }
    std::vector<uint32_t> cells;
    for (uint32_t cell = 0; cell < in_cell.size(); ++cell) {
      if (in_cell[cell]) {
        cells.push_back(cell);
      }
    }
    std::sort(cells.begin(), cells.end(), [&](uint32_t a, uint32_t b) {
      for (auto step = std::rbegin(kSteps); step != std::rend(kSteps); ++step) {
        const auto x = Cell(a, step->cell_size), y = Cell(b, step->cell_size);
        if (x != y) {
          return x < y;
        }
      }
      return false;
    });
    std::vector<uint32_t> next(in_cell.size());
    vertex_count_ = 0;
    for (const auto cell : cells) {
      next[cell] = vertex_count_;
      vertex_count_ += in_cell[cell];
    }
    vertex_ = Array<uint32_t>(node_count, true);
    cell_ = Array<uint32_t>(vertex_count_);
    for (size_t n = 0; n < node_count; ++n) {
      if (used[n]) {
        vertex_[n] = next[nodes_.cell[n]]++;
        cell_[vertex_[n]] = nodes_.cell[n];
      }
    }

    Network network;
    network.id = Array<uint32_t>(vertex_count_);
    network.first = Array<uint32_t>(vertex_count_ + 1);
    for (uint32_t v = 0; v < vertex_count_; ++v) {
      network.id[v] = v;
    }
    for (size_t n = 0; n < node_count; ++n) {
      if (edges_[n]) {
        network.first[vertex_[nodes_.twin[n]]] += edges_[n];
      }
    }
    uint64_t arc_count = 0;
    for (uint32_t v = 0; v <= vertex_count_; ++v) {
      arc_count += network.first[v];
      network.first[v] = arc_count; // the end of its arcs; the start once they are filled in
    }
    if (arc_count >= kNone) {
      Fail("too many edges");
    }
    network.arcs = Array<Arc>(arc_count);
    turns_ = Array<uint8_t>(nodes_.first_edge.back());
    Parallel(nodes_.tiles.size(), [&](size_t t, int thread) {
      auto& reader = *readers_[thread];
      if (reader.OverCommitted()) {
        reader.Trim();
      }
      std::vector<CheapestTurn> turns(metric_.costings.begin(), metric_.costings.end());
      const auto tile = reader.GetGraphTile(nodes_.tiles[t]);
      for (uint32_t i = 0; i < tile->header()->nodecount(); ++i) {
        const auto n = nodes_.first[t] + i;
        if (!edges_[n]) {
          continue;
        }
        const auto* node = tile->node(i);
        for (auto& turn : turns) {
          turn.SetNode(reader, node, tile);
        }
        const auto tail = vertex_[nodes_.twin[n]];
        for (uint32_t k = 0; k < node->edge_count(); ++k) {
          const GraphId id(nodes_.tiles[t].tileid(), nodes_.tiles[t].level(), node->edge_index() + k);
          const auto* edge = tile->directededge(id);
          if (metric_.Has(edge)) {
            const auto end = nodes_.Index(edge->endnode());
            const auto head = end == kNone ? kNone : vertex_[nodes_.twin[end]];
            const auto slot = __atomic_sub_fetch(&network.first[tail], 1, __ATOMIC_RELAXED);
            network.arcs[slot] = {head, Weight(id, node, edge, tile, turns,
                                               turns_[nodes_.first_edge[t] + id.id()])};
          }
        }
      }
    });
    // the threads fill in a vertex's arcs in any order: the file shall be the same every time
    Parallel((vertex_count_ >> 16) + 1, [&](size_t part, int) {
      const auto end = std::min<uint64_t>((part + 1) << 16, vertex_count_);
      for (uint64_t v = part << 16; v < end; ++v) {
        std::sort(network.arcs.begin() + network.first[v],
                  network.arcs.begin() + network.first[v + 1], [](const Arc& a, const Arc& b) {
                    return a.head != b.head ? a.head < b.head : a.weight < b.weight;
                  });
      }
    });
    Log(std::to_string(vertex_count_) + " vertices, " + std::to_string(arc_count) + " arcs");
    return network;
  }

  uint32_t Cell(uint32_t cell, uint32_t size) const {
    return size == kNoLimit ? 0 : cell / columns_ / size * columns_ + cell % columns_ / size;
  }

  // Contracts inside every cell and leaves what is left in network.
  std::vector<Results::Block> Contract(Network& network, const Step& step) {
    const auto size = network.id.size();
    std::vector<uint32_t> begins;
    for (size_t v = 0; v < size; ++v) {
      if (!v || Cell(cell_[network.id[v]], step.cell_size) !=
                    Cell(cell_[network.id[v - 1]], step.cell_size)) {
        begins.push_back(v);
      }
    }
    begins.push_back(size);
    const auto cells = begins.size() - 1;

    Array<uint8_t> arrives_from_outside(size);
    Parallel(cells, [&](size_t c, int) {
      for (auto k = network.first[begins[c]]; k < network.first[begins[c + 1]]; ++k) {
        const auto head = network.arcs[k].head;
        if (head != kNone && (head < begins[c] || head >= begins[c + 1])) {
          __atomic_store_n(&arrives_from_outside[head], 1, __ATOMIC_RELAXED);
        }
      }
    });

    std::vector<Results::Block> blocks(cells);
    struct Rest {
      std::vector<uint32_t> vertices;
      std::vector<std::pair<uint32_t, Arc>> arcs;
    };
    std::vector<Rest> rests(cells);
    Parallel(cells, [&](size_t c, int) {
      CellContraction work;
      work.arrives_from_outside = &arrives_from_outside;
      work.Run(network, begins[c], begins[c + 1], step);
      for (auto& v : work.vertices) {
        v = network.id[v];
      }
      for (auto& arc : work.up) {
        arc.head = network.id[arc.head];
      }
      blocks[c] = results_.Write(work.vertices, work.ends, work.up);
      rests[c] = {std::move(work.rest), std::move(work.between)};
    });

    uint64_t vertices = 0, arcs = 0;
    for (const auto& rest : rests) {
      vertices += rest.vertices.size();
      arcs += rest.arcs.size();
    }
    Array<uint32_t> renumbered(size, true);
    Network left;
    left.id = Array<uint32_t>(vertices);
    left.first = Array<uint32_t>(vertices + 1);
    left.arcs = Array<Arc>(arcs);
    uint32_t v = 0;
    for (const auto& rest : rests) {
      for (const auto old : rest.vertices) {
        left.id[v] = network.id[old];
        renumbered[old] = v++;
      }
    }
    for (const auto& rest : rests) {
      for (const auto& [tail, arc] : rest.arcs) {
        ++left.first[renumbered[tail] + 1];
      }
    }
    for (uint32_t i = 0; i < vertices; ++i) {
      left.first[i + 1] += left.first[i];
    }
    std::vector<uint32_t> next(left.first.begin(), left.first.begin() + vertices);
    for (auto& rest : rests) {
      for (const auto& [tail, arc] : rest.arcs) {
        left.arcs[next[renumbered[tail]]++] = {renumbered[arc.head], arc.weight};
      }
      rest = {};
    }
    network = std::move(left);
    Log(std::to_string(cells) + " cells contracted, left: " + std::to_string(vertices) +
        " vertices, " + std::to_string(arcs) + " arcs");
    return blocks;
  }

  // The vertices contracted last come first in the file: every query climbs through them.
  void Write(const std::string& path, const std::vector<std::vector<Results::Block>>& blocks) {
    Array<uint32_t> place(vertex_count_);
    uint32_t next = 0;
    uint64_t arc_count = 0;
    const auto for_each_block = [&](const auto& use) {
      for (auto step = blocks.rbegin(); step != blocks.rend(); ++step) {
        for (const auto& block : *step) {
          use(block, results_.Read(block));
        }
      }
    };
    for_each_block([&](const Results::Block& block, const uint32_t* vertices) {
      for (auto i = block.vertices; i-- > 0;) {
        place[vertices[i]] = next++;
      }
      arc_count += block.arcs;
    });
    if (next != vertex_count_ || arc_count >= kNone) {
      Fail("the hierarchy has " + std::to_string(next) + " vertices, " + std::to_string(arc_count) +
           " arcs");
    }

    const std::string part = path + ".part";
    FILE* file = fopen(part.c_str(), "wb");
    if (!file) {
      Fail("can't write " + part);
    }
    std::vector<char> buffer(1 << 20);
    setvbuf(file, buffer.data(), _IOFBF, buffer.size());
    bool ok = true;
    const auto put = [&](const void* data, size_t bytes) {
      ok = ok && fwrite(data, 1, bytes, file) == bytes;
    };
    const LowerBoundsFile::Header header{LowerBoundsFile::kMagic,
                                         nodes_.tiles.size(),
                                         nodes_.twin.size(),
                                         turns_.size(),
                                         vertex_count_,
                                         arc_count,
                                         LowerBoundsFile::Costs(metric_.source),
                                         0};
    put(&header, sizeof(header));
    for (size_t t = 0; t < nodes_.tiles.size(); ++t) {
      const auto tile = readers_[0]->GetGraphTile(nodes_.tiles[t]);
      const LowerBoundsFile::Tile entry{nodes_.tiles[t].value,
                                        nodes_.first[t],
                                        nodes_.first[t + 1] - nodes_.first[t],
                                        nodes_.first_edge[t],
                                        nodes_.first_edge[t + 1] - nodes_.first_edge[t],
                                        LowerBoundsFile::Fingerprint(*tile)};
      put(&entry, sizeof(entry));
    }
    for (size_t n = 0; n < nodes_.twin.size(); ++n) {
      const auto vertex = vertex_[nodes_.twin[n]];
      const auto placed = vertex == kNone ? kNone : place[vertex];
      put(&placed, sizeof(placed));
    }
    uint32_t end = 0;
    put(&end, sizeof(end));
    for_each_block([&](const Results::Block& block, const uint32_t* vertices) {
      const auto* ends = vertices + block.vertices;
      for (auto i = block.vertices; i-- > 0;) {
        end += ends[i] - (i ? ends[i - 1] : 0);
        put(&end, sizeof(end));
      }
    });
    for_each_block([&](const Results::Block& block, const uint32_t* vertices) {
      const auto* ends = vertices + block.vertices;
      const auto* arcs = reinterpret_cast<const UpArc*>(ends + block.vertices);
      for (auto i = block.vertices; i-- > 0;) {
        for (auto k = i ? ends[i - 1] : 0; k < ends[i]; ++k) {
          const UpArc arc{place[arcs[k].head], arcs[k].out, arcs[k].in};
          put(&arc, sizeof(arc));
        }
      }
    });
    put(turns_.begin(), turns_.size());
    ok = fclose(file) == 0 && ok;
    if (!ok) {
      Fail("can't write " + part);
    }
    std::filesystem::rename(part, path);
    Log("done, " + std::to_string(arc_count) + " arcs up, " +
        std::to_string(std::filesystem::file_size(path) >> 20) + " MB");
  }

  // The least costs to a place are right if and only if no road leads to a vertex with less left
  // than that (they are bounds) and from every vertex one leads on with exactly that (they are
  // tight).
  void Check(const std::string& directory, const Network& network, CheckReader& reader) const {
    if (!reader.reads) {
      struct Cancelled {};
      const std::function<void()> cancel = [&]() {
        if (reader.reads) {
          throw Cancelled{};
        }
      };
      try {
        LowerBoundsFile::Get(directory, metric_.source, reader, &cancel);
        Fail("a cancelled request finished checking the graph");
      } catch (const Cancelled&) {}
    }
    const auto file = LowerBoundsFile::Get(directory, metric_.source, reader);
    if (reader.reads != nodes_.tiles.size()) {
      Fail("the files should check the graph once between them");
    }
    if (!file) {
      Fail("the file can't be used");
    }
    std::vector<GraphId> node(vertex_count_);
    for (size_t t = 0; t < nodes_.tiles.size(); ++t) {
      for (auto n = nodes_.first[t]; n < nodes_.first[t + 1]; ++n) {
        if (nodes_.twin[n] == n && vertex_[n] != kNone) {
          node[vertex_[n]] = GraphId(nodes_.tiles[t].tileid(), nodes_.tiles[t].level(),
                                     static_cast<uint32_t>(n - nodes_.first[t]));
        }
      }
    }
    std::mt19937 random(1);
    std::vector<uint32_t> ends(2 * thread_count);
    for (auto& end : ends) {
      end = random() % vertex_count_;
    }
    std::atomic<uint64_t> reached{0}, wrong{0};
    Parallel(ends.size(), [&](size_t e, int) {
      const bool to = e % 2 == 0;
      LowerBounds bounds;
      bounds.Init({file}, to, {{node[ends[e]], 0.f}});
      // in units, read back from the float
      std::vector<double> cost(vertex_count_);
      std::vector<bool> tight(vertex_count_);
      for (uint32_t v = 0; v < vertex_count_; ++v) {
        cost[v] = bounds.Get(node[v]);
        reached += std::isfinite(cost[v]);
      }
      // Pair the searches. At this end the estimate for the other search must give the whole
      // cost between the ends (zero if disconnected). Elsewhere it must never be too high.
      const auto other_end = ends[e ^ 1];
      LowerBounds other;
      other.Init({file}, !to, {{node[other_end], 0.f}});
      const auto between = bounds.Between(other);
      wrong += bounds.Opposite(node[ends[e]], between) !=
               (std::isfinite(cost[other_end]) ? cost[other_end] : 0.);
      for (uint32_t v = 0; v < vertex_count_; ++v) {
        wrong += bounds.Opposite(node[v], between) > other.Get(node[v]);
        for (auto k = network.first[v]; k < network.first[v + 1]; ++k) {
          const auto& arc = network.arcs[k];
          if (arc.head == kNone) {
            continue;
          }
          const auto here = to ? v : arc.head, next = to ? arc.head : v;
          const double through = cost[next] + arc.weight / LowerBoundsFile::kUnitsPerSecond;
          const double rounding = 0.01 + 1e-6 * through; // floats have 24 bits
          wrong += cost[here] > through + rounding;
          if (std::abs(cost[here] - through) <= rounding) {
            tight[here] = true;
          }
        }
      }
      for (uint32_t v = 0; v < vertex_count_; ++v) {
        wrong += std::isfinite(cost[v]) && !tight[v] && v != ends[e];
      }
    });
    Log("checked " + std::to_string(ends.size()) + " places, " + std::to_string(reached) +
        " bounds, wrong: " + std::to_string(wrong));
    if (wrong) {
      Fail("wrong bounds");
    }
  }

  const Metric& metric_;
  Readers& readers_;
  const Nodes& nodes_;
  const Array<uint8_t>& edges_;
  const Array<uint8_t>& used_;
  std::chrono::steady_clock::time_point start_;
  uint32_t columns_ = 0;
  uint32_t vertex_count_ = 0;
  Array<uint32_t> vertex_; // per node: its vertex, only for the highest copy
  Array<uint32_t> cell_;   // per vertex
  Array<uint8_t> turns_;   // per edge: the code of the cheapest turn into it
  Results results_;
};

} // namespace

int main(int argc, char** argv) {
  const bool check = argc > 1 && std::string(argv[1]) == "--check";
  if (check) {
    --argc;
    ++argv;
  }
  if (argc < 3) {
    std::cerr
        << "usage: valhalla_build_lower_bounds [--check] <valhalla.json> <output directory> [threads] [metric…]\n";
    return 2;
  }
  boost::property_tree::ptree config;
  rapidjson::read_json(argv[1], config);
  auto& mjolnir = config.get_child("mjolnir");
  mjolnir.erase("traffic_extract"); // the bounds hold whatever the traffic is
  mjolnir.put("global_synchronized_cache", false);
  scratch_directory = argv[2];
  thread_count =
      std::max(1, argc > 3 ? atoi(argv[3]) : static_cast<int>(std::thread::hardware_concurrency()));
  const std::vector<std::string> wanted(argv + std::min(argc, 4), argv + argc);

  Readers readers;
  for (int t = 0; t < thread_count; ++t) {
    readers.push_back(std::make_unique<GraphReader>(mjolnir));
  }
  std::vector<Metric> metrics;
  for (const auto& metric : LowerBoundsMetrics()) {
    if (wanted.empty() || std::find(wanted.begin(), wanted.end(), metric.name) != wanted.end()) {
      metrics.emplace_back(metric);
    }
  }
  const auto nodes = ReadNodes(readers, metrics);
  auto check_reader = check ? std::make_unique<CheckReader>(mjolnir) : nullptr;
  for (size_t m = 0; m < metrics.size(); ++m) {
    Builder(metrics[m], readers, nodes, nodes.edges[m], nodes.used[m])
        .Build(scratch_directory, check_reader.get());
  }
}
