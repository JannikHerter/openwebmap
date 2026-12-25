package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable

/** Decimal places of the points in [FiresAnswer], about 100 m (packages/shared `FIRES_PRECISION`). */
const val FIRES_PRECISION = 3

/** What one satellite saw in one image (packages/shared `FirePass`). */
@Serializable
data class FirePass(
    val at: String,
    val satellite: String = "",
    /** Where it saw heat, as a polyline of [FIRES_PRECISION]. */
    val spots: String = "",
    /** The same where it is hot all year: factories, gas flares, volcanoes. */
    val usual: String = "",
)

/** Land that burnt (packages/shared `BurntArea`). `from`, `to`, `mapped`: days in UTC, "2026-08-19". */
@Serializable
data class BurntArea(
    val id: String,
    val from: String,
    val to: String,
    val mapped: String,
    val hectares: Int,
    val shape: WarningShape,
)

/** Heat that satellites saw in the last 24 hours, and what burnt in the last 30 days (packages/shared `FiresResponse`). */
@Serializable
data class FiresAnswer(
    /** What we ask for: west, south, east, north. */
    val bounds: List<Double>,
    val passes: List<FirePass>,
    val burnt: List<BurntArea>,
    /** When EFFIS last answered. */
    val checked: String? = null,
    val burntChecked: String? = null,
)
