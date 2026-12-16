package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.DeflaterOutputStream

class RecordBlocksTest {
    private fun block(from: Int, to: Int): ByteArray {
        val bytes = ByteBuffer.allocate((to - from) * 16).order(ByteOrder.LITTLE_ENDIAN)
        for (i in from until to) {
            bytes.putInt(90_000_000 + i).putInt(480_000_000 - i).putFloat(i / 2f)
            bytes.putShort(i.toShort()).put((i % 9).toByte()).put((i % 16).toByte())
        }
        val out = ByteArrayOutputStream()
        DeflaterOutputStream(out).use { it.write(bytes.array()) }
        return out.toByteArray()
    }

    private class Records(private val blocks: List<ByteArray>) : IndexDb {
        override fun <T> query(sql: String, args: Array<String>, row: (IndexRow) -> T): List<T> {
            val rows = when (sql) {
                "SELECT k, v FROM meta" -> listOf(
                    listOf("format", "2"), listOf("docs", "5000"), listOf("doc_block", "64"), listOf("word_block", "256"),
                )
                "SELECT z FROM rec ORDER BY i" -> blocks.map { listOf(it) }
                else -> emptyList()
            }
            return rows.map { values ->
                row(object : IndexRow {
                    override fun long(i: Int) = error("no integer columns")
                    override fun text(i: Int) = values[i] as String
                    override fun blob(i: Int) = values[i] as ByteArray
                })
            }
        }
    }

    @Test
    fun `records across the inflate buffer and a new compressed block stay in order`() {
        val index = RegionIndex(Records(listOf(block(0, 4700), block(4700, 5000))))
        for (i in listOf(0, 4095, 4096, 4699, 4700, 4999)) {
            assertEquals((90_000_000 + i) / 1e7, index.lon(i), 0.0)
            assertEquals((480_000_000 - i) / 1e7, index.lat(i), 0.0)
            assertEquals(i / 2.0, index.importance(i), 0.0)
            assertEquals(i, index.kv(i))
            assertEquals(i % 9, index.kind(i))
            assertEquals(i % 16, index.flags(i))
        }
    }

    @Test
    fun `a missing checksum still means damage even when all records fit`() {
        val last = block(4700, 5000)
        assertThrows(DamagedIndexException::class.java) {
            RegionIndex(Records(listOf(block(0, 4700), last.copyOf(last.size - 1))))
        }
    }
}
