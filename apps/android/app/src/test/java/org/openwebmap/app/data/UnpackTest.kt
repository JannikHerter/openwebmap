package org.openwebmap.app.data

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream
import kotlin.random.Random

/** The routing tiles as the server packs them, and what the phone makes of them. */
class UnpackTest {
    @get:Rule
    val folder = TemporaryFolder()

    /** Like routing tiles: stretches that pack well and stretches that don't. */
    private fun tilesLike(size: Int): ByteArray {
        val random = Random(7)
        val out = ByteArray(size)
        var i = 0
        while (i < size) {
            val run = minOf(size - i, 1 + random.nextInt(4096))
            if (random.nextBoolean()) random.nextBytes(out, i, i + run) else out.fill((i % 13).toByte(), i, i + run)
            i += run
        }
        return out
    }

    /** gzip members of `member` bytes each, one after the other. */
    private fun members(data: ByteArray, member: Int): ByteArray = ByteArrayOutputStream().also { out ->
        for (at in data.indices step member) GZIPOutputStream(out).let {
            it.write(data, at, minOf(member, data.size - at))
            it.finish()
        }
    }.toByteArray()

    private fun unpack(packed: ByteArray, limit: Unpacked, notes: MutableList<Unpacked> = ArrayList()): Pair<ByteArray, Unpacked> {
        val out = ByteArrayOutputStream()
        val end = unpackMembers(ByteArrayInputStream(packed), out, Unpacked(0, 0), limit, onMember = { notes += it })
        return out.toByteArray() to end
    }

    /** The repository's root, above the module the tests run in. */
    private fun repo(): File = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
        .first { File(it, "scripts/data/pack-routing.py").isFile }

    @Test
    fun `what the build script packs unpacks into the same bytes`() {
        // 10.5 MB: two whole members of 4 MiB and a shorter last one
        val tar = tilesLike(10 * 1024 * 1024 + 512 * 1024)
        val src = folder.newFile("koeln.routing.tar").apply { writeBytes(tar) }
        val gz = File(folder.root, "koeln.routing.tar.gz")
        val process = ProcessBuilder("python3", "-I", File(repo(), "scripts/data/pack-routing.py").path, src.path, gz.path)
            .redirectErrorStream(true).apply { environment()["PACK_JOBS"] = "2" }.start()
        assertTrue("pack-routing.py ran too long", process.waitFor(60, TimeUnit.SECONDS))
        val said = process.inputStream.bufferedReader().readText()
        assertEquals("pack-routing.py: $said", 0, process.exitValue())
        val packed = gz.readBytes()
        assertTrue("packed smaller", packed.size < tar.size)

        val notes = ArrayList<Unpacked>()
        val (unpacked, end) = unpack(packed, Unpacked(tar.size.toLong(), packed.size.toLong()), notes)
        assertArrayEquals(tar, unpacked)
        assertEquals(Unpacked(tar.size.toLong(), packed.size.toLong()), end)
        // a note after each member: of 4 MiB of the tar each, the last at the end of both files
        assertEquals(listOf(4L shl 20, 8L shl 20, tar.size.toLong()), notes.map { it.bytes })
        assertEquals(packed.size.toLong(), notes.last().packed)
        // … and each one is where a member begins: the rest of the file from there is the rest
        val second = notes[0]
        val rest = ByteArrayOutputStream()
        unpackMembers(ByteArrayInputStream(packed, second.packed.toInt(), packed.size), rest, second, end)
        assertArrayEquals(tar.copyOfRange(second.bytes.toInt(), tar.size), rest.toByteArray())
    }

    @Test
    fun `input that ends inside a member is a cut-off transfer, and the last whole member counts`() {
        val data = tilesLike(300_000)
        val packed = members(data, 100_000)
        val notes = ArrayList<Unpacked>()
        val out = ByteArrayOutputStream()
        val cut = packed.copyOfRange(0, packed.size - 1000)
        try {
            unpackMembers(ByteArrayInputStream(cut), out, Unpacked(0, 0), Unpacked(300_000, packed.size.toLong()), onMember = { notes += it })
            fail("expected the end of the input")
        } catch (_: EOFException) {
        }
        assertEquals(listOf(100_000L, 200_000L), notes.map { it.bytes })
        // what was written is the file's beginning (also beyond the last note)
        assertTrue(out.size() >= 200_000)
        assertArrayEquals(data.copyOfRange(0, out.size()), out.toByteArray())
        // the note's place in the packed file is where the third member begins
        val third = ByteArrayOutputStream()
        unpackMembers(ByteArrayInputStream(packed, notes[1].packed.toInt(), packed.size), third, notes[1], Unpacked(300_000, packed.size.toLong()))
        assertArrayEquals(data.copyOfRange(200_000, 300_000), third.toByteArray())
    }

    private fun refused(packed: ByteArray, limit: Unpacked) {
        try {
            unpack(packed, limit)
            fail("expected a refusal")
        } catch (_: BadPack) {
        }
    }

    @Test
    fun `what is no packed file of ours, or a damaged one, is refused`() {
        val data = tilesLike(200_000)
        val packed = members(data, 100_000)
        val limit = Unpacked(200_000, packed.size.toLong())
        // not gzip at all
        refused(data, limit)
        // a byte of the packed data changed (the inflater or the check sum notices)
        refused(packed.copyOf().also { it[it.size / 4] = (it[it.size / 4] + 1).toByte() }, limit)
        // the check sum of the last member changed
        refused(packed.copyOf().also { it[it.size - 8] = (it[it.size - 8] + 1).toByte() }, limit)
        // its length changed
        refused(packed.copyOf().also { it[it.size - 4] = (it[it.size - 4] + 1).toByte() }, limit)
        // more than the file has
        refused(packed, Unpacked(150_000, packed.size.toLong()))
        // … or than the packed file has
        refused(packed, Unpacked(200_000, packed.size - 1L))
    }

    @Test
    fun `members with a name in the header, as gzip writes them`() {
        val data = tilesLike(50_000)
        val plain = members(data, 50_000)
        // FNAME set, and the name after the 10 bytes of the header
        val named = plain.copyOfRange(0, 10).also { it[3] = 8 } + "koeln.routing.tar".toByteArray() + byteArrayOf(0) + plain.copyOfRange(10, plain.size)
        val (unpacked, end) = unpack(named, Unpacked(50_000, named.size.toLong()))
        assertArrayEquals(data, unpacked)
        assertEquals(named.size.toLong(), end.packed)
    }

    @Test
    fun `the note of how far a download is`() {
        val note = File(folder.root, "x.routing.tar.part.resume")
        assertEquals(null, readResume(note))
        writeResume(note, Unpacked(4194304, 1700000))
        assertEquals(Unpacked(4194304, 1700000), readResume(note))
        note.writeText("garbage")
        assertEquals(null, readResume(note))
    }
}
