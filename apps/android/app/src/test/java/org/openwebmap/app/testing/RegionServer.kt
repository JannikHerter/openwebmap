package org.openwebmap.app.testing

import kotlinx.coroutines.CompletableDeferred
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import java.io.File

/** The server of the region's files: each arrives once `arrive` is completed (false: it fails). */
internal class RegionServer : Http by FakeHttp(), FileDownloads {
    val arrive = CompletableDeferred<Boolean>()

    override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
        onProgress(0)
        if (!arrive.await()) return false
        to.writeBytes(ByteArray(bytes.toInt()))
        onProgress(bytes)
        return true
    }

    override suspend fun downloadPacked(path: String, to: File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean =
        download(path, to, bytes, server, onProgress)
}
