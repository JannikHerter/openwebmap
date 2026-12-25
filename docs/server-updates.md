# Updating your own server

For everybody who runs OpenWebMap on a server of their own, openwebmap.org included. How a deploy
works, and how to go back: [hosting.md](hosting.md#deploying).

**Only the newest version is supported.** There are no fixes for older ones and no promise that an
update from far behind works in one go. Problems with an older version: update first.

```bash
cd ~/openwebmap
scripts/deploy.sh check      # what would happen, and what you must do. Changes nothing that runs
scripts/deploy.sh            # the newest version; `scripts/deploy.sh release`: the newest release
```

## You must do

What an update can't do by itself, newest first. `scripts/deploy.sh` shows the steps that are new
since the version you run. With one for *before* the deploy it stops until you say that it is done
(`--steps-done`). Missing data (a search index in an old format …) isn't in this list: the script
finds that itself and says what to run.

- **2026-12-23, after the deploy:** renew the routing graph with the next
  [data update](hosting.md#updating-data). Until then long routes are refused as before, and the apps
  name the router's limit of 300 km for a ride of 400, and the new one of 450 for a ride beyond that.
  Not in the other order: the older Valhalla would take a ride of 450 km without the graph's new lower
  bounds and be busy with it for a minute or so _(estimate)_ ([Long routes](hosting.md#long-routes)).
- **2026-12-20, before the deploy:** if `infra/.env` has a line `VALHALLA_THREADS`, remove it, or set
  `VALHALLA_BACKGROUND_SEARCHES` with it (2 for four threads). The gateway now lets four long searches
  run at once, for Valhalla's new default of six threads: with fewer, one person's searches can hold
  every thread ([Router queue](hosting.md#router-queue)).

### Adding a step

In the pull request that makes it necessary, at the top of the list, as a line
`- **<date>, before the deploy:** …` or `… after the deploy:**`, further lines indented by two
spaces. Only what the operator must do, in one or two sentences with the command. Data that a
service can't start without belongs into `data_needs` (`scripts/dev/lib/switch.sh`) instead: the
script then looks for it, and nobody has to remember it. A changed line counts as a new step, so
don't polish old ones.

## Releases

A release is a tag `server-<date>` on a commit of main whose images CI has pushed, with the steps
since the release before as its notes. It is no other or better tested version than that commit: a
point to update to for those who don't want to follow every merge, and an email for those who
watch the repository's releases. Nothing makes one by itself, and there is none yet.

```bash
scripts/release-server.sh              # shows the release that would be made now
scripts/release-server.sh --publish    # makes it. On your own computer, needs gh
```
