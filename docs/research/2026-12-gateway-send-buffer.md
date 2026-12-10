# What a download costs the gateway in memory (2026-12-10)

Question: the gateway (Caddy 2.11, 128 MB limit on the serve host) sends the Android app's
offline regions, files of hundreds of MB to 2 GB. The kernel's socket buffers count against
the container's limit (`sock` in the cgroup's `memory.stat`). How many downloads at once
does the gateway survive, and what is the right bound: a smaller send buffer
(`net.ipv4.tcp_wmem`), a higher limit, or something in Caddy?

Measured with `scripts/bench/gateway-send-buffer.sh` on a developer machine (Linux 6.18,
12 cores, load 10–40 from other work), in containers of its own: Caddy 2.11.9 with a memory
limit serving Nederland's 1.97 GB routing tar, a router container that adds a round trip
time and a bandwidth limit (`tc netem` and `tbf`, 100 ms of queue), and a client container
with `curl`. Plain HTTP/1.1 (h1: a proxy or CDN in front, health checks) and HTTP/2 over
TLS (h2: what a phone gets from a box with `compose.tls.yml`; the app's OkHttp speaks no
HTTP/3). Nothing on openwebmap.org was changed; its settings were read.

## Short answer

- A send buffer holds two things: data on its way to the client (sent, not yet
  acknowledged), and data Caddy has written that the kernel has **not sent yet**. The
  second part is the waste: a slow download held 3.4 MB of it, because Linux lets the
  buffer grow to `tcp_wmem`'s maximum (4 MB by default) and Caddy fills whatever is free.
- `net.ipv4.tcp_notsent_lowat = 131072` limits only that second part: Caddy may write
  until 128 KB are waiting. A slow download then costs 0.1–0.3 MB of socket memory, and a
  fast one is as fast as before, because data on its way is not counted.
- It only works with `GODEBUG=multipathtcp=0`: Caddy's Go listens with Multipath TCP by
  default, and the kernel ignores `tcp_notsent_lowat` for connections of such a listener
  (measured: 4.2 MB not sent with the setting, 0.12 MB with MPTCP off as well).
- A smaller `tcp_wmem` maximum bounds memory too, but costs speed in proportion: 60–68
  Mbit/s per MB of buffer at 100 ms round trip, twice that at 50 ms. 1 MB limits a
  400 Mbit/s phone at 50 ms to 131–139 Mbit/s. So `tcp_wmem` is only pinned to Linux'
  default (4 MB), for hosts that raise it: openwebmap.org has 32 MB
  (`/etc/sysctl.d`), and its gateway container had inherited that.
- With both settings a gateway at 128 MB holds 200 slow downloads at once (at its limit)
  and 100 comfortably; at 64 MB (the 8 GB file) 50. Before, it was killed by 16 phones
  downloading at 50 Mbit/s each over HTTP/2 (with the box's 32 MB maximum), and by 10–15
  slow readers over HTTP/1.1. The limits in the three override files stay.

## Memory per download

32 downloads at once, Caddy limited to 256 MB, median of `sock` over 15 s divided by 32.
**Slow reader**: a fast path, `curl --limit-rate 2M` (an app or a proxy in front that takes
the data slowly). **Slow link**: the 32 share 64 Mbit/s at 60 ms round trip and read as fast
as it delivers (2 Mbit/s each).

| MB of socket memory per download | slow reader, h1 | slow link, h1 | slow reader, h2 | slow link, h2 |
| --- | --- | --- | --- | --- |
| Linux' defaults (`tcp_wmem` max 4 MB) | 3.3 | 0.4 | 0.6 | 0.4 |
| `tcp_wmem` max 2 MB | 1.7 | 0.4 | 1.0 | 0.4 |
| `tcp_wmem` max 1 MB | 0.9 | 0.4 | 0.3 | 0.4 |
| `tcp_wmem` max 512 KB | 0.5 | 0.4 | 0.2 | 0.4 |
| `tcp_wmem` max 256 KB | 0.2 | 0.2 | 0.1 | 0.2 |
| `tcp_notsent_lowat` 128 KB, Go's MPTCP listener | 3.2 | 0.4 | 0.6 | 0.4 |
| MPTCP off, no other setting | 3.4 | 0.4 | 0.9 | 0.4 |
| MPTCP off, `tcp_notsent_lowat` 16 KB | 0.1 | 0.1 | 0.0 | 0.1 |
| **MPTCP off, `tcp_notsent_lowat` 128 KB** | **0.3** | **0.2** | **0.1** | **0.2** |

The slow reader over h2 varies between runs (0.6–1.9 MB with the defaults): `curl` then
holds the data back with HTTP/2's own flow control, and less reaches the socket. `ss -tmi`
in Caddy's network namespace shows where the memory is: with the defaults a slow reader's
socket had `tb4194304` (the buffer at its maximum), 3.5 MB queued, of which
`notsent:3193080`.

What is on its way cannot be saved, and grows with the client's speed and distance: 16
phones at 50 Mbit/s each (60 ms, h2) held 5.2 MB each with a 32 MB maximum, 3.2 MB with
Linux' defaults and 1.1 MB with the two settings. Those downloads are short (2 GB in
5 minutes), and all of them together cannot have more on the way than the box's uplink
carries in one round trip.

Caddy's own memory comes on top: its heap grew by 0.2–0.4 MB per download (h2 more than
h1). With the socket memory bounded, that is now the bigger part.

## Speed

One download, 15 s, through a link of 100 or 400 Mbit/s with 20, 50 or 100 ms round trip.
Mbit/s over h2 (h1 is up to 7 % faster and otherwise the same):

| link, round trip | max 32 MB | 4 MB (default) | 2 MB | 1 MB | 512 KB | 256 KB | **MPTCP off, lowat 128 KB, 4 MB** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 Mbit/s, 20 ms | 95 | 94 | 94 | 94 | 94 | 94 | **95** |
| 100 Mbit/s, 50 ms | 93 | 93 | 92 | 92 | 73 | 38 | **93** |
| 100 Mbit/s, 100 ms | 89 | 89 | 89 | 59 | 34 | 17 | **89** |
| 400 Mbit/s, 20 ms | 377 | 375 | 375 | 311 | 171 | 94 | **375** |
| 400 Mbit/s, 50 ms | 369 | 366 | 226 | 131 | 71 | 38 | **367** |
| 400 Mbit/s, 100 ms | 350 | 210 | 110 | 63 | 34 | 18 | **206** |

A sender has to keep everything that is on its way until it is acknowledged, so the buffer
must hold what the link carries in one round trip: speed ≤ buffer ÷ round trip time (of the
buffer's bytes ~85 % are data). 4 MB is enough for ~540 Mbit/s at 50 ms and 1 Gbit/s at
27 ms; phones in the four countries are 10–50 ms from the box _(estimate)_. `tcp_notsent_lowat` at
16 KB or 128 KB changed no cell (the same numbers as the 4 MB column), and with a 32 MB
maximum next to it the last row was 350 again.

CPU: Caddy's CPU time per GB sent, four whole-file downloads, measured back to back:
1.16 s (h1) and 2.22 s (h2) with the two settings, 1.12 s and 2.19 s without. Runs at other
loads ranged 1.1–1.7 s and 2.0–3.0 s whatever the setting. More, smaller writes were to be
expected from the lower mark; at 128 KB they do not show.

## At the gateway's limit

Downloads arriving five a second (the 50 Mbit/s phones one a second), Caddy at the limit of
the override files. "Sockets" is `sock`, "Caddy" is `anon` in the cgroup's `memory.stat`:

| | 32 MB maximum (openwebmap.org) | Linux' defaults | MPTCP off, lowat 128 KB, max 4 MB |
| --- | --- | --- | --- |
| 128 MB, slow readers over h1 | killed (OOM) after 2–3 s, with 10–15 downloads | killed after 7 s, with ~35 | 200 run: 31 MB sockets, 54 MB Caddy |
| 128 MB, 16 phones at 50 Mbit/s each, h2 | killed after 17 s, 103 MB sockets | not run at this limit (3.2 MB each, above) | run: 18 MB sockets, 22 MB Caddy |
| 128 MB, slow links over h2, 2 Mbit/s each | 100 run at the limit: 74 MB sockets, 47 MB Caddy | 100 at the limit: 72 MB + 45 MB | 100 run: 19 MB + 52 MB; 200 at the limit: 37 MB + 85 MB |
| 64 MB, 50 downloads | killed after 2 s (h1) | | all four kinds run: ≤ 9 MB sockets, ≤ 35 MB Caddy |
| 256 MB, 200 downloads | | | all four kinds run: ≤ 37 MB sockets, ≤ 87 MB Caddy |

At the limit the kernel first frees the gateway's page cache and presses the buffers (200
slow links with the 32 MB maximum ran, at 43 MB of sockets); it kills when the buffers fill
faster than that, as with the fast phones. The numbers for Caddy include what earlier runs
in the same container left on its heap.

## The alternatives

- **A higher limit** buys downloads at 3.4 MB each (or more on a host with a bigger
  maximum) and bounds nothing: 256 MB would be ~65 slow readers.
- **A smaller `tcp_wmem` maximum** is the bound that needs no second setting, and the
  table above is its price. It also applies to everything the gateway sends over TCP (map
  tiles, API answers), though those are small.
- **Caddy** 2.11 has no setting for a socket's buffer or for the number of connections. Its
  write timeout would cut downloads that take longer than it (the app resumes them with a
  `Range` request) and frees nothing while they run.
- **HTTP/3** is UDP: none of this applies, Caddy buffers that data itself. Not measured;
  the Android app downloads over HTTP/2.

Turning MPTCP off costs clients that would use several paths at once (Wi-Fi and mobile data
together). Android's OkHttp and the browsers do not ask for it.

## openwebmap.org (read on 2026-12-10)

Host: Linux 6.12, `net.ipv4.tcp_wmem = 4096 65536 33554432` and the same maximum for
`tcp_rmem` from a file in `/etc/sysctl.d` (not from this repository's scripts),
`net.mptcp.enabled = 1`. A container's network namespace starts with the host's values, so
the gateway's sockets could grow to 32 MB each. Its cgroup: 122 of 128 MB in use (22 MB
process, 78 MB page cache, sockets ~0 at that moment), peak at the limit, 1,107 reclaims,
no OOM kill.

## Reproduce

```bash
# memory per download and at a limit; throughput; CPU. Sysctls for Caddy follow the label.
scripts/bench/gateway-send-buffer.sh memory default
CADDY_ENV=GODEBUG=multipathtcp=0 scripts/bench/gateway-send-buffer.sh memory fixed \
  net.ipv4.tcp_notsent_lowat=131072 "net.ipv4.tcp_wmem=4096 16384 4194304"
CADDY_MEMORY=128m CLIENTS=100 STAGGER=0.2 CLIENT_RATE=500k SLOW_LINK_MBIT=200 \
  scripts/bench/gateway-send-buffer.sh memory box "net.ipv4.tcp_wmem=4096 65536 33554432"
scripts/bench/gateway-send-buffer.sh throughput wmem1m "net.ipv4.tcp_wmem=4096 16384 1048576"
```

It needs Docker, `data/tiles/offline/*.routing.tar` (or `FILE=`), and the kernel's
`sch_netem` and `sch_tbf` modules. It starts and removes containers and networks named
`owm-sendbuf-<pid>-…`, and never touches the stack's.
