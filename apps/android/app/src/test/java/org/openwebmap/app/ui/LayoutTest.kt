package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/** How the map and the panel share the window on phones, tablets and foldables (all in dp). */
class LayoutTest {
    /** The hinge of a book-like foldable (673 × 841 dp when open), top to bottom. */
    private fun vertical(left: Float, right: Float, halfOpened: Boolean = false, separating: Boolean = true) =
        Fold(left, 0f, right, 841f, vertical = true, halfOpened = halfOpened, separating = separating)

    /** The same device turned: the fold runs left to right. */
    private fun horizontal(top: Float, bottom: Float, halfOpened: Boolean = true, separating: Boolean = true) =
        Fold(0f, top, 673f, bottom, vertical = false, halfOpened = halfOpened, separating = separating)

    @Test
    fun `a phone held upright has the panel as a sheet`() {
        assertEquals(PaneLayout.Sheet, chooseLayout(360f, 800f, null))
        assertEquals(PaneLayout.Sheet, chooseLayout(412f, 915f, null))
        assertEquals(PaneLayout.Sheet, chooseLayout(599f, 900f, null))
    }

    @Test
    fun `a phone on its side keeps the sheet`() {
        assertEquals(PaneLayout.Sheet, chooseLayout(800f, 360f, null))
        assertEquals(PaneLayout.Sheet, chooseLayout(851f, 379f, null))
    }

    @Test
    fun `a window from 600 by 380 dp has the panel at the side`() {
        assertEquals(PaneLayout.Side(widthDp = 270f, mapStartDp = 270f), chooseLayout(600f, 380f, null))
    }

    @Test
    fun `a small tablet gives the panel at most 45 percent of its width`() {
        // 600 × 960 dp upright
        assertEquals(PaneLayout.Side(widthDp = 270f, mapStartDp = 270f), chooseLayout(600f, 960f, null))
        val side = chooseLayout(800f, 1280f, null) as PaneLayout.Side
        assertEquals(360f, side.widthDp, 0.01f)
        assertEquals(side.widthDp, side.mapStartDp, 0f)
    }

    @Test
    fun `a large tablet has a panel of 400 dp`() {
        assertEquals(PaneLayout.Side(widthDp = 400f, mapStartDp = 400f), chooseLayout(1280f, 800f, null))
        assertEquals(PaneLayout.Side(widthDp = 400f, mapStartDp = 400f), chooseLayout(960f, 600f, null))
    }

    @Test
    fun `a foldable lying flat is a small tablet, its fold may be spanned`() {
        val flat = vertical(left = 336f, right = 337f, separating = false)
        val side = chooseLayout(673f, 841f, flat) as PaneLayout.Side
        assertEquals(673f * 0.45f, side.widthDp, 0.01f)
        assertEquals(side.widthDp, side.mapStartDp, 0f)
        assertEquals(chooseLayout(673f, 841f, null), chooseLayout(673f, 841f, flat))
    }

    @Test
    fun `a book has the panel on the left page and the map on the right one`() {
        // half opened like a book
        assertEquals(
            PaneLayout.Side(widthDp = 336f, mapStartDp = 337f),
            chooseLayout(673f, 841f, vertical(left = 336f, right = 337f, halfOpened = true)),
        )
        // two screens with a hinge between them, lying flat
        assertEquals(
            PaneLayout.Side(widthDp = 540f, mapStartDp = 574f),
            chooseLayout(1114f, 720f, vertical(left = 540f, right = 574f)),
        )
    }

    @Test
    fun `a foldable standing like a laptop has the map above the fold and the panel below`() {
        assertEquals(
            PaneLayout.Tabletop(mapBottomDp = 410f, panelTopDp = 431f),
            chooseLayout(673f, 841f, horizontal(top = 410f, bottom = 431f)),
        )
    }

    @Test
    fun `two screens one above the other keep the panel off the hinge, also lying flat`() {
        // a hinge with a gap separates whether or not the halves stand at an angle
        assertEquals(
            PaneLayout.Tabletop(mapBottomDp = 410f, panelTopDp = 431f),
            chooseLayout(673f, 841f, horizontal(top = 410f, bottom = 431f, halfOpened = false)),
        )
    }

    @Test
    fun `a narrow page beside the hinge gets the map, never a panel across the hinge`() {
        // a vertical hinge 200 dp from the right: the panel fills the wide left page
        assertEquals(
            PaneLayout.Side(widthDp = 463f, mapStartDp = 473f),
            chooseLayout(673f, 841f, vertical(left = 463f, right = 473f)),
        )
    }

    @Test
    fun `a hinge too close to an edge for a panel leaves the window to its size`() {
        // a vertical hinge 200 dp from the left: no room for a page of the panel
        assertEquals(chooseLayout(673f, 841f, null), chooseLayout(673f, 841f, vertical(left = 200f, right = 210f)))
        // the fold of a tabletop 150 dp from the top, or from the bottom
        assertEquals(chooseLayout(673f, 841f, null), chooseLayout(673f, 841f, horizontal(top = 150f, bottom = 160f)))
        assertEquals(chooseLayout(673f, 841f, null), chooseLayout(673f, 841f, horizontal(top = 650f, bottom = 660f)))
        // a phone-sized window with such a hinge keeps the sheet
        assertEquals(PaneLayout.Sheet, chooseLayout(412f, 700f, horizontal(top = 100f, bottom = 110f)))
    }

    @Test
    fun `a page of 280 dp on each side of the hinge is enough for a book`() {
        assertEquals(
            PaneLayout.Side(widthDp = 280f, mapStartDp = 290f),
            chooseLayout(570f, 700f, vertical(left = 280f, right = 290f)),
        )
        // 279 dp is not: and 569 dp is no side panel either
        assertEquals(PaneLayout.Sheet, chooseLayout(569f, 700f, vertical(left = 279f, right = 289f)))
    }
}
