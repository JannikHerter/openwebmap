package org.openwebmap.app.core.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LibraryTest {
    @Test
    fun `without the library there is no answer, and no crash`() {
        val library = Library()
        assertEquals(1, library.use { 1 })
        var tries = 0
        // what Java throws at the first call, and at every later one
        for (error in listOf(UnsatisfiedLinkError("libowm.so"), NoClassDefFoundError("Native"))) {
            assertNull(library.use<Int> { tries++; throw error })
        }
        assertEquals(1, tries)
        assertNull(library.use { 1 })
    }

    @Test(expected = IllegalStateException::class)
    fun `other mistakes are not hidden`() {
        Library().use<Int> { error("a mistake") }
    }
}
