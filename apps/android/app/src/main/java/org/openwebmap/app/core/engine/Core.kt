package org.openwebmap.app.core.engine

import org.openwebmap.app.core.geo.LngLat
import java.nio.BufferUnderflowException
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Asks the shared logic (web: `engine/core.ts`): pure functions that take a request and give an
 * answer at once, from any thread. [kind] is the function, as `call` in
 * engine/crates/owm-ffi/src/call.rs names it. Null if it can't answer: a mistake in it that is
 * caught there costs this answer, not the app, and so does a device that can't load the library.
 */
fun askCore(kind: String, request: Writer): Reader? =
    library.use { Native.call(kind.encodeToByteArray(), request.bytes()) }?.let(::Reader)

internal val library = Library()

/** The native library, which an installation may lack (an APK for another processor) or fail to load. */
internal class Library {
    @Volatile
    private var missing = false

    /** Null, now and from then on, when it isn't there. */
    fun <T> use(call: () -> T?): T? {
        if (missing) return null
        return try {
            call()
        } catch (_: LinkageError) {
            // (Java tries to load it once: later calls fail with another error of this kind)
            missing = true
            null
        }
    }
}

/**
 * Something that stays in the shared logic between questions (`keep` in engine/crates/owm-ffi/src/kept.rs:
 * a trip being driven). For one thread at a time.
 */
class KeptCore private constructor(private var handle: Int) {
    /** Null after a mistake in it that is caught there: it is gone then, open another. */
    fun ask(request: Writer): Reader? = library.use { Native.ask(handle, request.bytes()) }?.let(::Reader)

    fun close() {
        Native.drop(handle)
        // (another may get the number)
        handle = 0
    }

    companion object {
        /** Null for a request it can't read, and where the library can't be loaded. */
        fun open(kind: String, request: Writer): KeptCore? =
            library.use { Native.keep(kind.encodeToByteArray(), request.bytes()) }?.takeIf { it != 0 }?.let(::KeptCore)
    }
}

/*
 * How requests and answers are written: values one after the other, little-endian, texts and lists
 * with their length in front. The same few lines are in engine/crates/owm-core/src/wire.rs and
 * the web app's engine/wire.ts.
 */

class Writer {
    private var buffer = room(1024)

    private fun room(size: Int) = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)

    private fun with(count: Int): ByteBuffer {
        if (buffer.remaining() < count) {
            buffer.flip()
            buffer = room((buffer.limit() + count) * 2).put(buffer)
        }
        return buffer
    }

    fun u8(value: Int) {
        with(1).put(value.toByte())
    }

    fun i32(value: Int) {
        with(4).putInt(value)
    }

    fun f64(value: Double) {
        with(8).putDouble(value)
    }

    fun text(value: String) {
        val bytes = value.encodeToByteArray()
        i32(bytes.size)
        with(bytes.size).put(bytes)
    }

    fun point(p: LngLat) {
        f64(p.lon)
        f64(p.lat)
    }

    fun <T> list(items: List<T>, write: (T) -> Unit) {
        i32(items.size)
        items.forEach(write)
    }

    fun bytes(): ByteArray = buffer.array().copyOf(buffer.position())
}

/** Throws [BufferUnderflowException] past the end: the two sides don't agree on the format. */
class Reader(bytes: ByteArray) {
    private val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

    fun u8(): Int = buffer.get().toInt() and 0xff

    fun i32(): Int = buffer.getInt()

    fun f64(): Double = buffer.getDouble()

    fun text(): String = ByteArray(i32()).also { buffer.get(it) }.decodeToString()

    fun <T> list(read: () -> T): List<T> = List(i32()) { read() }
}
