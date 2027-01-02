package org.openwebmap.app.core.engine

import org.junit.Assert.assertEquals
import org.junit.Test

/** The web app's engine/wire.test.ts. */
class WireTest {
    @Test
    fun `a request grows at any value`() {
        // the first room is 1024 bytes: let each kind of value be the one that no longer fits
        for (before in 1010..1030) {
            for (last in listOf("u8", "i32", "f64", "text")) {
                val writer = Writer()
                repeat(before) { writer.u8(it % 251) }
                when (last) {
                    "u8" -> writer.u8(7)
                    "i32" -> writer.i32(7)
                    "f64" -> writer.f64(7.0)
                    else -> writer.text("Straße")
                }
                writer.i32(-5)
                val reader = Reader(writer.bytes())
                repeat(before) { assertEquals(it % 251, reader.u8()) }
                when (last) {
                    "u8" -> assertEquals(7, reader.u8())
                    "i32" -> assertEquals(7, reader.i32())
                    "f64" -> assertEquals(7.0, Double.fromBits((reader.i32().toLong() and 0xffffffffL) or (reader.i32().toLong() shl 32)), 0.0)
                    else -> assertEquals("Straße", reader.list { reader.u8().toByte() }.toByteArray().decodeToString())
                }
                assertEquals(-5, reader.i32())
            }
        }
    }
}
