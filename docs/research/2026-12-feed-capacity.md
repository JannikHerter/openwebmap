# Live traffic memory and routing checks, December 2026

These measurements come from the earlier, broader country capacity trial. The
traffic changes were ported separately and checked on smaller replays.

The trial kept all measurements and road points. It packed coordinates only
when they round-tripped exactly, shared storage within each poll or site table, and
wrote shortcuts without copying the live speed map. Poll intervals, freshness limits,
matching budgets and the archive format stayed the same.

## Synthetic feeds

Three polls of 120,000 simulated NDW travel-time sites used the XML parser, SQLite
match cache, speed merge, shortcut index and a private traffic archive. With Node
24.18.0, a 768 MiB old-space limit, a 1,088 MiB cgroup and no swap, the trial measured
heap plus ArrayBuffers after forced collection between polls.

| One run per version | Before | With compact storage and writer |
| --- | ---: | ---: |
| Retained after poll three | 368.4 MiB | 262.6 MiB |
| Peak process RSS | 992.8 MiB | 825.9 MiB |

Both runs gave the same digest across 525 map responses, merged edge speeds, writer
counts, tile headers and every speed slot. The check normalized the process epoch and
nonzero header timestamps. **With normal garbage collection the new version still
reached the cgroup limit** and completed after reclaim. Other feeds and concurrent
clients need additional memory. Production sizing requires a replay of the full workload.

With 20 geographically separate synthetic feeds, skipping feeds outside a view cut
CPU time for 400 local views from 3.54–3.62 s to 0.35–0.40 s in two runs per version.
The responses matched. Wide views that included most feeds saw no consistent gain.

In a separate replay, 1,024 polls each kept one road and replaced 512 others. Recycling
retired IDs changed the epoch seven times. After expiry the table held 65,537 names
instead of 524,289, and retained memory fell from 62.5 to 12.5 MiB. Joining shapes
and speeds within each epoch gave identical results for all 525,312 segments.

## Routing on the 20-country trial graph

Valhalla 3.9.3 ran against a private archive and simulated detector, travel-time and
closure feeds on the Luxembourg City to Esch-sur-Alzette route. Both versions matched
all three readings and wrote eight road edges and four shortcuts, with one closure
of each kind. Without live speeds the 19.285 km route crossed the closed edge. With
live speeds both the default and bidirectional searches avoided it and all nine
closure vertices on a 19.300 km route. Both shutdowns restored the slots and route.
