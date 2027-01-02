package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable

/** Decimal places of the areas in [WarningsMapAnswer], about 100 m (packages/shared `WARNINGS_MAP_PRECISION`). */
const val WARNINGS_MAP_PRECISION = 3

/** Polygons, each an outer ring and its holes, as polylines of [WARNINGS_MAP_PRECISION]. */
typealias WarningShape = List<List<String>>

/** A warning for the map: without its texts, which [PlacesApi.warningAreas] has (packages/shared `MapWarning`). */
@Serializable
data class MapWarning(
    val id: String,
    val group: String = "",
    val severity: String = "moderate",
    val source: String = "dwd",
    val onset: String? = null,
    val expires: String? = null,
    val issuer: String? = null,
    val issued: String? = null,
    /** Its simplified area: an index into the answer's `shapes`. */
    val shape: Int,
)

/**
 * A country whose warnings the map can't show, or not all of them: an empty map there doesn't
 * mean that there is no warning (packages/shared `WarningGap`).
 */
@Serializable
data class WarningGap(
    /** ISO code in lower case. */
    val country: String,
    /** "none": no service we read. "areas": a warning's area is missing. "old": no answer lately. "coast": only some for the coast or the sea are missing. */
    val why: String,
    val shape: WarningShape = emptyList(),
)

/** All warnings in force or ahead, with simplified areas (packages/shared `WarningsMapResponse`). */
@Serializable
data class WarningsMapAnswer(
    val warnings: List<MapWarning>,
    val shapes: List<WarningShape>,
    val gaps: List<WarningGap>,
    /** When each publisher last answered. */
    val checked: Map<String, String> = emptyMap(),
)

/** Warnings with their texts and their areas as published (packages/shared `WarningAreasResponse`). */
@Serializable
data class WarningAreas(
    val warnings: List<WeatherWarning>,
    /** GeoJSON `MultiPolygon` coordinates, for each area of the warnings asked for. */
    val areas: List<List<List<List<List<Double>>>>>,
)
