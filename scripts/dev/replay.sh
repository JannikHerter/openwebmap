#!/usr/bin/env bash
# Synthetic and recorded cases, no stack or device. See docs/development.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

case "${1:-all}" in
  web)
    pnpm exec vitest run apps/transit/test/changes.test.ts \
      apps/web/src/{transit/liveTrip,importer/importDialog,trip/tripTools}.app.test.ts \
      apps/web/src/nav/{routeOverview,gpsSignal,reroute,outAndBack,turnBack}.app.test.ts \
      apps/web/src/{ui/nearbyList,search/nearbyWords}.app.test.ts
    ;;
  core)
    apps/android/scripts/core-test.sh LiveTripTest NavigationSessionTest ImporterTest
    ;;
  android)
    cd apps/android
    # Share one heap and release it before the next job gets the slot.
    ../../scripts/dev/heavy-lock.sh -- ./gradlew --no-daemon --max-workers=1 -Pkotlin.compiler.execution.strategy=in-process \
      '-Dorg.gradle.jvmargs=-Xmx2304m -XX:TieredStopAtLevel=1 -XX:+UseSerialGC -XX:ReservedCodeCacheSize=240m -Dfile.encoding=UTF-8' \
      :app:testDebugUnitTest \
      --tests '*AppFlowTest.reroutingInOverviewKeepsTheOverviewUntilRecenter' \
      --tests '*AppFlowTest.aGpxWithoutPlacesOffersItsTracksBeforeRoutingOneOfThem' \
      --tests '*AppFlowTest.tripToolsRoutesOnlyTheFirstOfTwoGpxTracks' \
      --tests '*AppFlowTest.takeoutPreviewCanBeCancelledAndReopenedWithoutSavingDuplicates' \
      --tests '*ParkingReminderTest' --tests '*OfflineStoreTest' --console=plain
    ;;
  traffic)
    scripts/dev/heavy-lock.sh -- node apps/traffic/scripts/replay-closure.ts
    ;;
  all)
    scripts/dev/replay.sh web
    scripts/dev/replay.sh core
    # Queue once for the graph build and the JVM tests.
    scripts/dev/heavy-lock.sh -- bash -ec 'scripts/dev/replay.sh traffic && scripts/dev/replay.sh android'
    ;;
  *) echo "usage: scripts/dev/replay.sh [web|core|traffic|android]" >&2; exit 64 ;;
esac
