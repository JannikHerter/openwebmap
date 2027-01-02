package org.openwebmap.app

import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.offline.parseRegionList
import org.openwebmap.app.data.OkHttpApi
import org.openwebmap.app.data.Unpacked
import org.openwebmap.app.data.unpackMembers
import java.io.File
import java.security.MessageDigest

/**
 * Compares unpacking a region as it downloads with unpacking the saved gzip file.
 * Logs timings for both (`adb logcat -s OwmPacked`). Run with
 * `-Pandroid.testInstrumentationRunnerArguments.owmPacked=<server URL>`, and
 * `owmPackedRegion=<id>` for another region than the largest one; ~2 × the region's routing
 * tiles of room on the device.
 */
@RunWith(AndroidJUnit4::class)
class PackedRoutingTest {
    private val args = InstrumentationRegistry.getArguments()

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(1 shl 20)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private inline fun seconds(block: () -> Unit): Double {
        val start = System.nanoTime()
        block()
        return (System.nanoTime() - start) / 1e9
    }

    private fun say(text: String) {
        Log.i("OwmPacked", text)
        println("OwmPacked: $text")
    }

    @Test
    fun packedRoutingTilesUnpackIntoTheSameFile() {
        val server = args.getString("owmPacked")
        assumeTrue("needs a server with packed routing tiles", server != null)
        val api = OkHttpApi { server!! }
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val dir = File(context.getExternalFilesDir(null), "packed-test").apply {
            deleteRecursively()
            mkdirs()
        }
        try {
            runBlocking {
                val list = parseRegionList(api.get("/tiles/offline/regions.json", emptyList()).body)
                assertNotNull("no list of regions on $server", list)
                val packed = list!!.filter { it.routingGzBytes > 0 }
                val region = args.getString("owmPackedRegion")?.let { id -> packed.firstOrNull { it.id == id } } ?: packed.maxByOrNull { it.routingBytes }
                assertNotNull("the list names no packed routing tiles", region)
                region!!
                val mb = 1e6
                say("${region.id}: ${region.routingBytes / mb} MB of routing tiles, ${region.routingGzBytes / mb} MB packed; ${dir.usableSpace / mb} MB free")

                // packed, unpacked as it arrives (what the app does)
                val unpacked = File(dir, "unpacked.routing.tar")
                val tPacked = seconds {
                    assertTrue(api.downloadPacked("/tiles/offline/${region.files}.routing.tar.gz", unpacked, region.routingBytes, region.routingGzBytes) {})
                }
                assertEquals(region.routingBytes, unpacked.length())
                val packedHash = sha256(unpacked)
                unpacked.delete()

                // unpacking alone: the packed file on the device first, then unpacked from there
                val gz = File(dir, "routing.tar.gz")
                val tGz = seconds {
                    assertTrue(api.download("/tiles/offline/${region.files}.routing.tar.gz", gz, region.routingGzBytes) {})
                }
                val out = File(dir, "local.routing.tar")
                val tUnpack = seconds {
                    gz.inputStream().use { input ->
                        out.outputStream().use { output ->
                            assertEquals(
                                Unpacked(region.routingBytes, region.routingGzBytes),
                                unpackMembers(input, output, Unpacked(0, 0), Unpacked(region.routingBytes, region.routingGzBytes)),
                            )
                        }
                    }
                }
                assertEquals(packedHash, sha256(out))
                say("sha256 $packedHash (both)")
                say("packed, unpacked on the way: %.1f s (%.0f MB/s of tar)".format(tPacked, region.routingBytes / mb / tPacked))
                say("packed file alone: %.1f s; unpacking it from the device's storage: %.1f s (%.0f MB/s of tar)".format(tGz, tUnpack, region.routingBytes / mb / tUnpack))
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
