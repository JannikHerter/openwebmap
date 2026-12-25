#!/usr/bin/env python3
"""Which data feeds are too old, for check.sh (docs/hosting.md#monitoring).

  feeds.py <state.json> <new state.json> <service>=<answer.json> …

Each answer is a service's /v1/sources (FeedStatus in packages/shared); an empty or broken one
means the service didn't answer. Prints the report. check.sh puts the new state in place of the
old one once the report has arrived. Exit code:

  0  no feed is too old
  3  some are, as the last time (or for the first time)
  4  a new one is, and some were the last time: the ping service has to hear of it separately

What keeps it quiet and honest:
- A feed's age counts from its last success or, if that is older, from the newest time in its
  data. The limit is the feed's own (maxAgeS), else a day.
- The services forget their successes when they restart, so the last one is kept here. A feed
  that never had one counts from the first time it was seen.
- A feed has to be too old for half an hour in a row: after an outage of the box or a service
  its first polls get their turn.
- A service that doesn't answer is another check's business: its feeds stay as they were.
"""

import json
import os
import sys
import time
from datetime import datetime, timezone

DAY = 86_400
CONFIRM_S = 1_800


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def seconds(iso):
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def span(s):
    if s >= 2 * DAY:
        return f"{s / DAY:.0f} d"
    return f"{s / 3600:.0f} h" if s >= 3600 else f"{s / 60:.0f} min"


def check(source, before, now):
    """The feed's new state: when it was first `seen`, its last news, too `old` since, `dead`."""
    known = {"seen": now, **before}
    times = [seconds(source.get(k)) for k in ("lastSuccessAt", "dataAt")]
    if times[0] is not None:
        news = min(t for t in (*times, now) if t is not None)
        known["news"] = max(known.get("news", 0), news)
    limit = source.get("maxAgeS") or DAY
    if now - known.get("news", known["seen"]) <= limit:
        known.pop("old", None)
        known["dead"] = False
    else:
        known.setdefault("old", now)
        known["dead"] = known.get("dead", False) or now - known["old"] >= CONFIRM_S
    known["limit"] = limit
    # (untrusted text from the publishers: one line, not too long)
    known["error"] = " ".join(str(source.get("lastError") or "").split())[:160]
    return known


def line(key, feed, is_new, now):
    news = feed.get("news")
    if news:
        age = f"no news for {span(now - news)}"
    else:
        day = datetime.fromtimestamp(feed["seen"], timezone.utc).date()
        age = f"nothing since {day}, when it was first seen"
    text = f"  {'NEW ' if is_new else ''}{key}: {age} (limit {span(feed['limit'])})"
    return text + (f": {feed['error']}" if feed["error"] else "")


def main(state_file, new_state_file, *answers):
    now = time.time()
    state = load(state_file)
    before = state if isinstance(state, dict) else {}
    after = {}
    silent = []
    for answer in answers:
        service, path = answer.split("=", 1)
        body = load(path)
        sources = body.get("sources") if isinstance(body, dict) else None
        if not isinstance(sources, list):
            silent.append(service)
            for key, feed in before.items():
                if key.startswith(f"{service}/"):
                    after[key] = {k: v for k, v in feed.items() if k != "old" or feed["dead"]}
            continue
        for source in sources:
            key = f"{service}/{source['id']}"
            after[key] = check(source, before.get(key, {}), now)

    dead = [k for k, feed in after.items() if feed["dead"]]
    new = [k for k in dead if not before.get(k, {}).get("dead")]
    summary = f"feeds: {len(after) - len(dead)} of {len(after)} have news"
    if dead:
        summary += f", {len(dead)} too old:"
    if silent:
        summary += f" (no answer from: {' '.join(silent)})"
    print(summary)
    for key in new + [k for k in dead if k not in new]:
        print(line(key, after[key], key in new, now))

    with open(new_state_file, "w", encoding="utf-8") as f:
        json.dump(after, f)
    if not dead:
        return 0
    was_down = any(feed.get("dead") for feed in before.values())
    return 4 if new and was_down else 3


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
