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
    data class Side(val widthDp: Float, val mapStartDp: Float) : PaneLayout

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

fun chooseLayout(widthDp: Float, heightDp: Float, fold: Fold?): PaneLayout {
    if (fold != null && fold.separating) {
        if (fold.vertical) {
            // a book: the panel on the left page, the map on the right one. With a narrow
            // right page the map is narrow; anything else would put a panel across the hinge.
            if (fold.left >= 280f) return PaneLayout.Side(widthDp = fold.left, mapStartDp = fold.right)
            // a left page too narrow for a panel (no device has one): as without a fold
        } else if (fold.top >= 200f && heightDp - fold.bottom >= 200f) {
            // a laptop (or two screens above each other): the map on the upper half, the
            // panel on the lower one, nothing across the fold
            return PaneLayout.Tabletop(mapBottomDp = fold.top, panelTopDp = fold.bottom)
        }
    }
    if (widthDp >= SIDE_PANEL_MIN_WIDTH_DP && heightDp >= SIDE_PANEL_MIN_HEIGHT_DP) {
        // at most 45 % of the window, so the map stays the main thing on a small tablet
        val width = minOf(SIDE_PANEL_WIDTH_DP, widthDp * 0.45f)
        return PaneLayout.Side(widthDp = width, mapStartDp = width)
    }
    return PaneLayout.Sheet
}
