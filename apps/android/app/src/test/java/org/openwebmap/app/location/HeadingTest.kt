package org.openwebmap.app.location

import android.view.Surface
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.robolectric.RobolectricTestRunner
import kotlin.math.cos
import kotlin.math.sin

/** The way the phone points, from the rotation sensor to the cone on the map. */
@RunWith(RobolectricTestRunner::class)
class HeadingTest {
    private fun dir(deg: Double) = Math.toRadians(deg).let { doubleArrayOf(sin(it), cos(it), 0.0) }
    private fun neg(v: DoubleArray) = DoubleArray(3) { -v[it] }
    private val up = doubleArrayOf(0.0, 0.0, 1.0)

    /** The rotation matrix for the device's x, y and z axes, each given in east, north, up. */
    private fun matrix(x: DoubleArray, y: DoubleArray, z: DoubleArray) =
        FloatArray(9) { i -> listOf(x, y, z)[i % 3][i / 3].toFloat() }

    private fun assertAngle(expected: Double, actual: Double?, delta: Double = 0.01) {
        val diff = ((actual!! - expected + 540).mod(360.0)) - 180
        assertEquals("$actual is not $expected", 0.0, diff, delta)
    }

    @Test
    fun `flat on the table, the top of the screen points the way`() {
        for (a in listOf(0.0, 45.0, 135.0, 270.0)) {
            assertAngle(a, headingFromRotationMatrix(matrix(dir(a + 90), dir(a), up), Surface.ROTATION_0))
        }
    }

    @Test
    fun `held upright, the back camera looks the way`() {
        for (a in listOf(10.0, 200.0)) {
            // y up, the screen (z) towards the person behind it
            assertAngle(a, headingFromRotationMatrix(matrix(dir(a + 90), up, neg(dir(a))), Surface.ROTATION_0))
        }
    }

    @Test
    fun `tilted towards the person, it still points the same way`() {
        val a = 60.0
        for (tilt in listOf(30.0, 60.0, 85.0, 90.0)) {
            val t = Math.toRadians(tilt)
            val forward = dir(a)
            // the top of the screen lifts from forward to up, the screen faces back towards the person
            val y = DoubleArray(3) { forward[it] * cos(t) + up[it] * sin(t) }
            val z = DoubleArray(3) { -forward[it] * sin(t) + up[it] * cos(t) }
            assertAngle(a, headingFromRotationMatrix(matrix(dir(a + 90), y, z), Surface.ROTATION_0))
        }
    }

    @Test
    fun `held upright and leaning to one side, it is still where the camera looks`() {
        val a = 120.0
        for (roll in listOf(-30.0, 30.0, 60.0)) {
            val t = Math.toRadians(roll)
            val right = dir(a + 90)
            // turned in the screen's plane: the top leans towards the right
            val x = DoubleArray(3) { right[it] * cos(t) - up[it] * sin(t) }
            val y = DoubleArray(3) { up[it] * cos(t) + right[it] * sin(t) }
            assertAngle(a, headingFromRotationMatrix(matrix(x, y, neg(dir(a))), Surface.ROTATION_0))
        }
    }

    @Test
    fun `turned sideways, the top of the screen is a side of the phone`() {
        val a = 30.0
        // ROTATION_90 (Display.getRotation): the phone turned anticlockwise, its right side (+x) is
        // now the top of the screen
        assertAngle(a, headingFromRotationMatrix(matrix(dir(a), dir(a - 90), up), Surface.ROTATION_90))
        // ROTATION_270: turned clockwise, its left side (-x) is the top
        assertAngle(a, headingFromRotationMatrix(matrix(neg(dir(a)), dir(a + 90), up), Surface.ROTATION_270))
        // upside down: its bottom (-y)
        assertAngle(a, headingFromRotationMatrix(matrix(dir(a - 90), neg(dir(a)), up), Surface.ROTATION_180))
    }

    @Test
    fun `no direction when the top and the back cancel out`() {
        // tipped back past upright, the screen facing the sky behind: the top points backwards
        // (north here) as much as the back of the phone points forwards
        val p = Math.toRadians(125.6)
        val y = doubleArrayOf(0.0, cos(p), sin(p))
        val z = doubleArrayOf(0.0, -sin(p), cos(p))
        assertNull(headingFromRotationMatrix(matrix(doubleArrayOf(1.0, 0.0, 0.0), y, z), Surface.ROTATION_0))
    }

    @Test
    fun `the compass points a few degrees east of true north in Cologne`() {
        // about 4° east in Cologne in the 2020s; the map wants true north
        val cologne = LngLat(6.96, 50.94)
        val t = 1_798_761_600_000L // 2027-01-01
        assertEquals(3.5, declinationAt(cologne, t), 1.5)
    }

    @Test
    fun `the filter passes the first heading at once, and small changes not at all`() {
        val f = HeadingFilter()
        assertAngle(100.0, f.add(100.0))
        assertNull(f.add(101.0))
        assertNull(f.add(99.5))
    }

    @Test
    fun `the filter turns the short way round north`() {
        val f = HeadingFilter()
        f.add(358.0)
        var shown = 358.0
        repeat(30) { f.add(4.0)?.let { shown = it } }
        // it went over 0°, not back through 180° (and stops within a step of the end)
        assertAngle(4.0, shown, delta = 1.5)
        // the first step: a quarter of the way, over north
        val g = HeadingFilter()
        g.add(350.0)
        assertAngle(355.0, g.add(10.0), delta = 0.1)
    }

    @Test
    fun `after a reset the next heading is passed on at once`() {
        val f = HeadingFilter()
        f.add(100.0)
        assertEquals(true, f.reset())
        assertAngle(101.0, f.add(101.0))
        assertEquals(false, HeadingFilter().reset())
    }
}
