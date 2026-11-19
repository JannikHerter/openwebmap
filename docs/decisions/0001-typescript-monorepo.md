# 0001 — TypeScript monorepo with pnpm workspaces

Status: accepted (2026-11-19)

## Context
We need a web app and a traffic-ingestion service that share data types (the traffic API).
The team is small (one junior developer + coding agents), so one language and one toolchain
matter more than raw performance.

## Decision
- One repository, pnpm workspaces: `apps/*` (deployables) and `packages/*` (libraries).
- TypeScript everywhere. Node ≥ 24 runs `.ts` directly (type stripping), so the backend has
  no build step. Only erasable TS syntax is allowed (`erasableSyntaxOnly`).
- Biome for lint + format, Vitest for tests.
- Heavy lifting (routing, geocoding, tiles) is done by existing open-source services; we
  don't reimplement them.

## Consequences
- XML (DATEX II) parsing in Node must be streaming (`saxes`) — files are hundreds of MB.
- If the traffic service ever becomes CPU-bound (map matching is done by Valhalla, so it
  shouldn't), parts can move to Rust/Go behind the same HTTP API.
