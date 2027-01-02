#!/usr/bin/env bash
# What a download costs the gateway in socket memory, and what a cap on its send buffer
# costs a fast client (docs/research/2026-12-gateway-send-buffer.md).
#
# Runs in containers of its own, never the stack's gateway: a Caddy with a memory limit and
# the sysctls under test, a router that adds a round trip time and a bandwidth limit
# (tc netem/tbf), and a client with curl. Caddy and the client sit in two internal Docker
# networks and reach each other through the router, so the shaping needs no root on the host.
#
#   scripts/bench/gateway-send-buffer.sh memory     <label> [sysctl=value …]
#   scripts/bench/gateway-send-buffer.sh throughput <label> [sysctl=value …]
#   scripts/bench/gateway-send-buffer.sh cpu        <label> [sysctl=value …]
#
# e.g. … memory cap1m "net.ipv4.tcp_wmem=4096 16384 1048576"
#
# Environment:
#   FILE             the file to serve (default: the biggest routing.tar.gz in data/tiles/offline)
#   CADDY_MEMORY     Caddy's limit (256m), CADDY_ENV its variables ("GODEBUG=multipathtcp=0")
#   PROTOCOLS        "h1 h2": plain HTTP/1.1, HTTP/2 over TLS
#   memory:          CLIENTS (32), STAGGER (seconds between their starts, 0), SCENARIOS
#                    ("slow-reader slow-link"), CLIENT_RATE (the slow readers' curl
#                    --limit-rate, 2M), SLOW_LINK_MBIT (what the slow-link clients share, 64),
#                    SLOW_LINK_RTT (60 ms), QUEUE_MS (the link's queue, 100), SS=1 (two sockets' ss -tmi lines on stderr)
#   throughput:      RATES ("100 400", Mbit/s), RTTS ("20 50 100", ms)
#   SECONDS_PER_RUN  15
# Output: tab-separated lines on stdout. Leaves the image owm-sendbuf-tools:1 (9 MB).
set -euo pipefail

mode="${1:?memory, throughput or cpu}"
label="${2:?a label for the output lines}"
shift 2
sysctls=("$@")

root="$(cd "$(dirname "$0")/../.." && pwd)"
FILE="${FILE:-$(ls -S "$root"/data/tiles/offline/*.routing.tar.gz | head -1)}"
CLIENTS="${CLIENTS:-32}"
CLIENT_RATE="${CLIENT_RATE:-2M}"
STAGGER="${STAGGER:-0}"
SLOW_LINK_MBIT="${SLOW_LINK_MBIT:-64}"
SLOW_LINK_RTT="${SLOW_LINK_RTT:-60}"
QUEUE_MS="${QUEUE_MS:-100}"
SCENARIOS="${SCENARIOS:-slow-reader slow-link}"
RATES="${RATES:-100 400}"
RTTS="${RTTS:-20 50 100}"
SECONDS_PER_RUN="${SECONDS_PER_RUN:-15}"
CADDY_MEMORY="${CADDY_MEMORY:-256m}"
PROTOCOLS="${PROTOCOLS:-h1 h2}"
CADDY_ENV="${CADDY_ENV:-}"

p="owm-sendbuf-$$"
# two /24 that nothing else on a developer machine is likely to use
net_s="10.231.$(($$ % 120 * 2)).0/24"
net_c="10.231.$(($$ % 120 * 2 + 1)).0/24"
ip_of() { echo "${1%.0/24}.$2"; }
caddy_ip="$(ip_of "$net_s" 10)"
router_s="$(ip_of "$net_s" 2)"
router_c="$(ip_of "$net_c" 2)"
client_ip="$(ip_of "$net_c" 10)"

tmp="$(mktemp -d)"
cleanup() {
	docker rm -f "$p-caddy" "$p-router" "$p-client" >/dev/null 2>&1 || true
	docker network rm "$p-s" "$p-c" >/dev/null 2>&1 || true
	rm -rf "$tmp"
}
trap cleanup EXIT

tools="owm-sendbuf-tools:1"
if ! docker image inspect "$tools" >/dev/null 2>&1; then
	docker build -q -t "$tools" - >&2 <<'EOF'
FROM alpine:3.22
RUN apk add --no-cache iproute2 iproute2-tc curl
EOF
fi

# plain HTTP/1.1 on 8080 (Caddy sends the file with sendfile) and HTTP/2 over TLS on 8443
# (what a phone gets from a box with compose.tls.yml: Caddy encrypts and writes)
cat >"$tmp/Caddyfile" <<'EOF'
{
	admin off
	auto_https disable_redirects
	skip_install_trust
}
http://:8080, https://:8443 {
	tls internal {
		on_demand
	}
	root * /srv
	file_server
}
EOF

docker network create --internal --subnet "$net_s" "$p-s" >/dev/null
docker network create --internal --subnet "$net_c" "$p-c" >/dev/null

caddy_args=()
for s in "${sysctls[@]}"; do caddy_args+=(--sysctl "$s"); done
for e in $CADDY_ENV; do caddy_args+=(-e "$e"); done
docker run -d --name "$p-caddy" --memory "$CADDY_MEMORY" --memory-swap "$CADDY_MEMORY" \
	--network "$p-s" --ip "$caddy_ip" "${caddy_args[@]}" \
	-v "$tmp/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$FILE:/srv/file.bin:ro" \
	caddy:2.11 >/dev/null
docker run -d --name "$p-router" --cap-add NET_ADMIN --sysctl net.ipv4.ip_forward=1 \
	--memory 512m --network "$p-s" --ip "$router_s" "$tools" sleep infinity >/dev/null
docker network connect --ip "$router_c" "$p-c" "$p-router"
docker run -d --name "$p-client" --cap-add NET_ADMIN --memory 2g \
	--network "$p-c" --ip "$client_ip" "$tools" sleep infinity >/dev/null
# the two ends reach each other through the router (the Caddy image has no ip command: a
# helper in its network namespace adds the route)
docker run --rm --network "container:$p-caddy" --cap-add NET_ADMIN "$tools" \
	ip route add "$net_c" via "$router_s"
docker exec "$p-client" ip route add "$net_s" via "$router_c"

# the router's interface towards the client carries the file, the one towards Caddy the ACKs
if_to() { docker exec "$p-router" sh -c "ip -o -4 addr show | awk -v ip='$1' '\$4 ~ \"^\"ip\"/\" {print \$2}'"; }
if_c="$(if_to "$router_c")"
if_s="$(if_to "$router_s")"

# shape <Mbit/s or 0> <round trip ms>: the bandwidth limit with its queue on the data,
# the whole round trip's delay on the ACKs (the sender only sees their sum)
shape() {
	docker exec "$p-router" sh -c "tc qdisc del dev $if_c root 2>/dev/null; tc qdisc del dev $if_s root 2>/dev/null; true"
	if [ "$1" != 0 ]; then
		docker exec "$p-router" tc qdisc add dev "$if_c" root tbf rate "${1}mbit" burst 256kb latency "${QUEUE_MS}ms"
	fi
	if [ "$2" != 0 ]; then
		docker exec "$p-router" tc qdisc add dev "$if_s" root netem delay "${2}ms" limit 200000
	fi
}

url() { if [ "$1" = h2 ]; then echo "https://$caddy_ip:8443/file.bin"; else echo "http://$caddy_ip:8080/file.bin"; fi; }

cg="/sys/fs/cgroup/system.slice/docker-$(docker inspect --format '{{.Id}}' "$p-caddy").scope"
[ -r "$cg/memory.stat" ] || { echo "cannot read $cg" >&2; exit 1; }
mem_stat() { awk -v k="$1" '$1 == k {print $2}' "$cg/memory.stat"; }
mb() { awk -v b="$1" 'BEGIN {printf "%.1f", b / 1048576}'; }

for _ in $(seq 50); do
	docker exec "$p-client" curl -fsS -o /dev/null -r 0-0 "$(url h1)" 2>/dev/null && break
	sleep 0.2
done
# the certificate (on demand) and the file's first megabytes, before anything is measured
docker exec "$p-client" curl -fsSk -o /dev/null -r 0-1048575 "$(url h2)"

# median of the cgroup's socket memory while the downloads run, per client and in total with
# the process's own (anon); whether the kernel killed Caddy at its limit
measure_memory() { # <scenario> <protocol> <curl arguments…>
	local scenario="$1" proto="$2"
	shift 2
	local before_sock before_anon
	before_sock="$(mem_stat sock)"
	before_anon="$(mem_stat anon)"
	docker exec -d "$p-client" sh -c "for i in \$(seq $CLIENTS); do curl -sk -o /dev/null $* '$(url "$proto")' & sleep $STAGGER; done; wait"
	# a sample a second from the first client on; the result is over the last SECONDS_PER_RUN
	local settle samples=() anon=() v t=0
	settle="$(awk -v n="$CLIENTS" -v s="$STAGGER" 'BEGIN {printf "%d", n * s + 8}')"
	while [ "$t" -lt $((settle + SECONDS_PER_RUN)) ]; do
		v="$(mem_stat sock 2>/dev/null)" || break
		[ -n "$v" ] || break
		samples+=("$v")
		anon+=("$(mem_stat anon 2>/dev/null)")
		sleep 1
		t=$((t + 1))
	done
	if [ "$(docker inspect --format '{{.State.Running}}' "$p-caddy")" != true ]; then
		printf 'memory\t%s\t%s\t%s\tclients=%s\tlimit=%s\tKILLED after %s s (OOMKilled=%s), last sock_mb=%s anon_mb=%s\n' \
			"$label" "$scenario" "$proto" "$CLIENTS" "$CADDY_MEMORY" "$t" \
			"$(docker inspect --format '{{.State.OOMKilled}}' "$p-caddy")" \
			"$(mb "$(printf '%s\n' 0 "${samples[@]}" | tail -1)")" "$(mb "$(printf '%s\n' 0 "${anon[@]}" | grep . | tail -1)")"
		exit 0
	fi
	# a file too small for the run would leave fewer downloads than the result is divided by
	local running
	running="$(docker exec "$p-client" sh -c "pgrep -x curl | wc -l")"
	if [ "$running" != "$CLIENTS" ]; then
		echo "only $running of $CLIENTS downloads still run after $t s: FILE too small?" >&2
		exit 1
	fi
	samples=("${samples[@]: -$SECONDS_PER_RUN}")
	anon=("${anon[@]: -$SECONDS_PER_RUN}")
	local sock_med anon_med
	sock_med="$(printf '%s\n' "${samples[@]}" | sort -n | sed -n "$(((${#samples[@]} + 1) / 2))p")"
	anon_med="$(printf '%s\n' "${anon[@]}" | sort -n | sed -n "$(((${#anon[@]} + 1) / 2))p")"
	if [ -n "${SS:-}" ]; then
		docker run --rm --network "container:$p-caddy" "$tools" ss -tmin 2>/dev/null | grep -A1 ":8[04]" | head -4 | cut -c1-900 >&2 || true
	fi
	docker exec "$p-client" pkill curl || true
	sleep 3
	printf 'memory\t%s\t%s\t%s\tclients=%s\tlimit=%s\tsock_per_client_mb=%s\tanon_per_client_mb=%s\tsock_mb=%s\tanon_mb=%s\treclaims_at_limit=%s\n' \
		"$label" "$scenario" "$proto" "$CLIENTS" "$CADDY_MEMORY" \
		"$(mb $(((sock_med - before_sock) / CLIENTS)))" "$(mb $(((anon_med - before_anon) / CLIENTS)))" \
		"$(mb "$sock_med")" "$(mb "$anon_med")" "$(awk '$1 == "max" {print $2}' "$cg/memory.events")"
}

case "$mode" in
memory)
	for proto in $PROTOCOLS; do
		for scenario in $SCENARIOS; do
			if [ "$scenario" = slow-reader ]; then
				# a fast path, but the app or a proxy in front takes the data slowly
				shape 0 0
				measure_memory slow-reader "$proto" --limit-rate "$CLIENT_RATE"
			else
				# the clients share a thin line and read as fast as it delivers
				shape "$SLOW_LINK_MBIT" "$SLOW_LINK_RTT"
				measure_memory slow-link "$proto"
			fi
		done
	done
	;;
throughput)
	for proto in $PROTOCOLS; do
		for rate in $RATES; do
			for rtt in $RTTS; do
				shape "$rate" "$rtt"
				echo "throughput $label $proto ${rate} Mbit/s ${rtt} ms" >&2
				out="$(docker exec "$p-client" curl -sk -o /dev/null --max-time "$SECONDS_PER_RUN" \
					-w '%{size_download} %{time_total}' "$(url "$proto")" || true)"
				printf 'throughput\t%s\t%s\tlink_mbit=%s\trtt_ms=%s\tmbit=%s\n' "$label" "$proto" "$rate" "$rtt" \
					"$(echo "$out" | awk '{printf "%.1f", $1 * 8 / $2 / 1e6}')"
			done
		done
	done
	;;
cpu)
	# Caddy's CPU time for the whole file, four times, no shaping
	shape 0 0
	for proto in $PROTOCOLS; do
		usage() { awk '$1 == "usage_usec" {print $2}' "$cg/cpu.stat"; }
		before="$(usage)"
		out="$(docker exec "$p-client" sh -c "for i in 1 2 3 4; do curl -sk -o /dev/null -w '%{size_download} %{time_total}\n' '$(url "$proto")'; done")"
		after="$(usage)"
		printf 'cpu\t%s\t%s\tcpu_s_per_gb=%s\tmb_per_s=%s\n' "$label" "$proto" \
			"$(echo "$out" | awk -v us="$((after - before))" '{b += $1} END {printf "%.2f", us / 1e6 / (b / 1e9)}')" \
			"$(echo "$out" | awk '{b += $1; t += $2} END {printf "%.0f", b / t / 1e6}')"
	done
	;;
*)
	echo "unknown mode $mode" >&2
	exit 1
	;;
esac
