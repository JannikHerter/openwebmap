package org.openwebmap.app

import org.robolectric.annotation.Config

/** The same journeys on a small tablet, where the panel is beside the map instead of on a sheet. */
@Config(qualifiers = "w960dp-h600dp-land-mdpi")
class AppFlowTabletTest : AppFlowTest()
