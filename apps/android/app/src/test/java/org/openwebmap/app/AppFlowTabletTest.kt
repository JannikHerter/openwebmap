package org.openwebmap.app

import org.robolectric.annotation.Config

/**
 * The same journeys on a small tablet, where the panel is beside the map instead of on a sheet.
 * CI runs them on the merge train and on main, not on a pull request (`owm.quick` in
 * app/build.gradle.kts): after a change to a wide layout, run them yourself.
 */
@Config(qualifiers = "w960dp-h600dp-land-mdpi")
class AppFlowTabletTest : AppFlowTest()
