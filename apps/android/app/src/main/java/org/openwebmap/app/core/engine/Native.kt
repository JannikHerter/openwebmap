package org.openwebmap.app.core.engine

/**
 * The logic shared with the web app, in Rust: `libowm.so`, built by engine/build.sh. Its side of
 * these functions is engine/crates/owm-ffi/src/jni.rs, which names this class. Use [Core].
 *
 * Only plain Java types here: a library belongs to one class loader, and Robolectric has several.
 * The JVM tests keep this class out of them (`packagesToNotAcquire` in app/build.gradle.kts).
 */
internal object Native {
    init {
        System.loadLibrary("owm")
    }

    /** Null for a kind of question the library doesn't know, or a request it can't read. */
    @JvmStatic
    external fun call(kind: ByteArray, request: ByteArray): ByteArray?

    /** The number of what is kept now; 0 as null above. */
    @JvmStatic
    external fun keep(kind: ByteArray, request: ByteArray): Int

    /** Null as above, and for one that is gone. */
    @JvmStatic
    external fun ask(handle: Int, request: ByteArray): ByteArray?

    @JvmStatic
    external fun drop(handle: Int)
}
