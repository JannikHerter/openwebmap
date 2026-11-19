# 0002 — Valhalla as routing engine

Status: accepted (2026-11-19)

## Context
Live traffic is the core feature. Candidates: OSRM, GraphHopper, Valhalla.

## Decision
Valhalla, because:
- **Live traffic without restarts**: speeds live in a memory-mapped `traffic.tar` (one
  8-byte slot per directed edge). Writing a slot changes routes immediately.
  OSRM needs a re-customisation step per update; GraphHopper's open-source edition has no
  live traffic.
- Historical/predicted speeds (`valhalla_add_predicted_traffic`) for later.
- Built-in **map matching** (`trace_attributes`) that returns edge GraphIds — exactly what we
  need to map traffic feeds onto the graph.
- Multimodal costing (car, bike, foot), turn-by-turn narration in many languages.
- Used by Headway/maps.earth and Ferrostar (future mobile navigation SDK).

## Consequences
- Edge ids are only valid for one graph build → match cache must be invalidated on rebuild.
- One `traffic.tar` per Valhalla instance → horizontal scaling needs a speed-table
  distribution mechanism (roadmap).
- Valhalla prefers a single OSM extract → regions are merged with osmium first.
