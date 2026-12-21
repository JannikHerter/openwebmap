package org.openwebmap.app.core.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AreaLayoutTest {
    private val area = OfflineRegion(mapBytes = 33, routingBytes = 120, routingGzBytes = 55)
    private val layout = AreaLayout(listOf(-1, 3, 3, 80, 30, 30), listOf(96, 45, 99, -1, 10, 21))

    @Test
    fun `both coordinate systems must cover exactly the listed file including the literal`() {
        assertTrue(layout.valid(area))
        assertFalse(layout.valid(area.copy(mapBytes = 34)))
        assertFalse(layout.valid(area.copy(routingBytes = 119)))
        assertFalse(layout.valid(area.copy(routingGzBytes = 56)))
        assertFalse(layout.copy(map = listOf(5, 33, 33)).valid(area))
        assertFalse(layout.copy(map = listOf(-1, 10, 3, 80, 23, 30)).valid(area))
        assertFalse(layout.copy(map = listOf(-1, 3, 3, Long.MAX_VALUE, 30, 30)).valid(area))
        assertFalse(layout.copy(routing = listOf(-1, 55, 120, 0)).valid(area))
        assertFalse(layout.copy(routing = listOf(10, -1, 10, -1, 56, 110)).valid(area))
        assertFalse(layout.copy(routing = listOf(0, 0, 0, -1, 55, 120)).valid(area))
        assertFalse(layout.copy(routing = List(3 * (MAX_AREA_CELLS * 3 + 2)) { 1L }).valid(area))
    }

    @Test
    fun `lots of fragments still cost at most eleven requests, skipping the biggest runs on the wire`() {
        val target = (1..100).flatMap {
            listOf(AreaPart(it * 10_000_000L, it * 100_000L, 22_000_000L - it), AreaPart(1000L + it, 1, 1))
        }
        val file = File("area")
        val local = target.filterIndexed { i, _ -> i % 2 == 0 }.associateWith { CopyFrom(file, 0, 0) }
        assertEquals((180..198 step 2).toSet(), copies(target, local).keys)
        // Several small parts together are worth copying, even if they moved within the file.
        val together = target.slice(listOf(0, 2, 4, 6, 8))
        assertEquals(together.indices.toSet(), copies(together, local).keys)
        assertTrue(copies(together.take(3), local).isEmpty())
        val part = target.last { it in local }
        assertTrue(copies(listOf(part.copy(bytes = 1), part.copy(wire = 2_000_000)), local).isEmpty())
    }
}
