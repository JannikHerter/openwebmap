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
- A smaller `tcp_wmem` maximum bounds both parts, but costs speed in proportion: 60–68
  Mbit/s per MB of buffer at 100 ms round trip, twice that at 50 ms. 1 MB limits a
  400 Mbit/s phone at 50 ms to 131–139 Mbit/s. So `tcp_wmem` is pinned to Linux' default,
  4 MB, which a 400 Mbit/s phone does not feel at 50 ms. openwebmap.org has 32 MB
  (`/etc/sysctl.d`), and its gateway container had inherited that: there the pin costs a
  400 Mbit/s client 100 ms away 350 → 206 Mbit/s, and nothing at 50 ms.
- The pin is what bounds the data on its way. That part is small on a line with a short
  queue (1.1 MB for a phone at 50 Mbit/s), but mobile networks can queue for a second or
  more _(from the literature, not measured)_, and the sender fills the queue: 16 phones at
  50 Mbit/s behind a 1 s queue held 6.1 MB each with the 32 MB maximum (98 MB of sockets,
  the gateway at its 128 MB limit) and 3.7 MB each with 4 MB.
- So with the settings a download costs 0.2 MB of socket memory on a slow line, 1.1 MB at
  50 Mbit/s and up to 3.7 MB behind a deep queue, plus 0.2–0.4 MB of Caddy's own. A
  gateway at 128 MB holds 100 slow downloads comfortably and 200 at its limit (64 MB, the
  8 GB file: 50), and about 25 of the worst kind _(estimate: 128 MB less Caddy, by
  3.7 + 0.4 MB)_. Before, it was killed by 16 phones at 50 Mbit/s each over HTTP/2 (short
  queue, the box's 32 MB maximum) and by 10–15 slow readers over HTTP/1.1. The limits in
  the three override files stay; for more downloads at once, raise `GATEWAY_MEMORY`.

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

## What is on its way

`tcp_notsent_lowat` does not count the data that is sent and not yet acknowledged, and
that part grows with the client's speed and with how long the path holds data: the round
trip plus the queue in front of the slowest link, which the sender (CUBIC) fills until
packets are dropped or the buffer is full. 16 downloads over h2, one starting a second,
60 ms round trip, Caddy at 128 MB. MB of socket memory per download:

| | Linux' defaults | 32 MB maximum | MPTCP off, lowat 128 KB, 32 MB | **MPTCP off, lowat 128 KB, 4 MB** |
| --- | --- | --- | --- | --- |
| 50 Mbit/s each, 100 ms queue | 3.2 (at 256 MB) | killed (OOM) after 17 s, at 103 MB of sockets | 1.1 | **1.1** |
| 50 Mbit/s each, 1 s queue | | | 6.1 (98 MB: at the limit) | **3.7** |
| 10 Mbit/s each, 2 s queue | | | 3.4 | **2.9** |

So the maximum is the bound for this part, and with 4 MB the highest value measured was
3.7 MB a download. Below
the maximum no setting helps: with every download behind a deep queue, the sockets together
hold up to what the box's uplink sends in that queue's time. The test client took any window (its receive buffer could grow to 32 MB); a phone's
is smaller, so these are upper values. Not measured: other congestion control (BBR does
not fill queues).

Caddy's own memory comes on top: its heap grew by 0.2–0.4 MB per download (h2 more than
h1). For a slow download that is now the bigger part; for a fast one behind a deep queue
the sockets still are (the next section).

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
must hold what the link carries in one round trip: the speed cannot be more than the
buffer divided by the round trip time. Measured it is less, since the buffer's bytes are
not all data: 1 MB carried 0.85 MB on the way, 4 MB 2.6–2.8 MB (the 100 ms row). By that
row 4 MB are enough for ~420 Mbit/s at 50 ms and 1 Gbit/s at ~21 ms _(estimate)_; phones
in the four countries are 10–50 ms from the box _(estimate)_. `tcp_notsent_lowat` at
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
| 128 MB, 16 phones at 50 Mbit/s each, h2, 100 ms queue | killed after 17 s, 103 MB sockets | not run at this limit (3.2 MB each, above) | run: 18 MB sockets, 22 MB Caddy |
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
# 16 phones at 50 Mbit/s each behind a 1 s queue
CADDY_MEMORY=128m CLIENTS=16 STAGGER=1 SLOW_LINK_MBIT=800 QUEUE_MS=1000 SCENARIOS=slow-link \
  PROTOCOLS=h2 CADDY_ENV=GODEBUG=multipathtcp=0 scripts/bench/gateway-send-buffer.sh memory deep \
  net.ipv4.tcp_notsent_lowat=131072 "net.ipv4.tcp_wmem=4096 16384 4194304"
```

It needs Docker with cgroup v2 and the systemd cgroup driver (it reads Caddy's
`memory.stat` under `/sys/fs/cgroup/system.slice/`), `data/tiles/offline/*.routing.tar` (or
`FILE=`, big enough to last a run), and the kernel's `sch_netem` and `sch_tbf` modules. It starts and removes containers and networks named
`owm-sendbuf-<pid>-…`, and never touches the stack's.
