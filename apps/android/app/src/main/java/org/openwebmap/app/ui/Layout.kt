package org.openwebmap.app.ui

/*
 * How the map and the panel share the window, from its size and (on foldables) its hinge.
 * Plain numbers in, a decision out: unit-tested without a device.
 */

/** A fold or hinge that divides the window (all in dp, window coordinates). */
data class Fold(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float,
    /** The fold runs top to bottom (a book), not left to right (a laptop). */
    val vertical: Boolean,
    /** Half opened: the two halves stand at an angle. */
    val halfOpened: Boolean,
    /** Content must not span it (a hinge with a gap, or a half-opened fold). */
    val separating: Boolean,
)

sealed interface PaneLayout {
    /** Phones: the map fills the window, the panel is a sheet at the bottom. */
    data object Sheet : PaneLayout

    /** Wide windows: the panel at the start, `widthDp` wide; the map is clear from `mapStartDp`. */
    data class Side(val widthDp: Float, val mapStartDp: Float, val compactNavigation: Boolean = false) : PaneLayout

    /** Half opened like a laptop: the map above the fold, the panel below it. */
    data class Tabletop(val mapBottomDp: Float, val panelTopDp: Float) : PaneLayout
}

/** From this width a side panel leaves enough map (Material's "medium" width class). */
const val SIDE_PANEL_MIN_WIDTH_DP = 600f
private const val SIDE_PANEL_WIDTH_DP = 400f

/**
 * A side panel needs this much height too. Most phones on their side have it (and a sheet
 * would leave them a strip of map); only small ones keep the sheet.
 */
private const val SIDE_PANEL_MIN_HEIGHT_DP = 380f

fun chooseLayout(widthDp: Float, heightDp: Float, fold: Fold?, navigating: Boolean = false): PaneLayout {
    // A fold that separates (a hinge with a gap, or a half-opened one) always divides the
    // window between the panel and the map, however small a part gets: nothing may lie
    // across it. A book: the panel on the left page. A laptop, or two screens above each
    // other: the panel on the lower part.
    if (fold != null && fold.separating) {
        return if (fold.vertical) PaneLayout.Side(widthDp = fold.left, mapStartDp = fold.right)
        else PaneLayout.Tabletop(mapBottomDp = fold.top, panelTopDp = fold.bottom)
    }
    // A turn above a footer can cover the entire map on a short landscape phone.
    // Leave at least 200 dp of map beside them, with room for speed and credits.
    if (navigating && widthDp >= 480f && heightDp < 480f) {
        val width = minOf(SIDE_PANEL_WIDTH_DP, widthDp - 200f, maxOf(320f, widthDp * 0.45f))
        return PaneLayout.Side(widthDp = width, mapStartDp = width, compactNavigation = true)
    }
    if (widthDp >= SIDE_PANEL_MIN_WIDTH_DP && heightDp >= SIDE_PANEL_MIN_HEIGHT_DP) {
        // at most 45 % of the window, so the map stays the main thing on a small tablet
        val width = minOf(SIDE_PANEL_WIDTH_DP, widthDp * 0.45f)
        return PaneLayout.Side(widthDp = width, mapStartDp = width)
    }
    return PaneLayout.Sheet
}
