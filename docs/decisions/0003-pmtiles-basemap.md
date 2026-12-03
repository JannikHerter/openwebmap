# 0003 — Protomaps PMTiles for the basemap

Status: accepted (2026-11-19)

## Decision
Use a bbox extract of the Protomaps daily planet build as one `.pmtiles` file, rendered with
MapLibre GL JS and the `@protomaps/basemaps` style.

## Why
- No tile server to run: one static file, served with HTTP range requests from any web server,
  object storage (R2: no egress fees) or CDN.
- No tile rendering pipeline to maintain (Planetiler builds happen upstream at Protomaps).
- OSM's public tile servers may not be used by third-party apps at scale.

## Consequences
- The map style is our own, written for the Protomaps tile schema (ADR 0015); our overlays
  are inserted below the label layers.
- Updating = downloading a new extract (~9 GB for DE + NL).
