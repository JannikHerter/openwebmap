package org.openwebmap.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which part of a file a server says it sends for a download that goes on. */
class RangeStartTest {
    @Test
    fun `reads where the part begins and how large the file is`() {
        assertEquals(ContentRange(5, 9, 10), contentRange("bytes 5-9/10"))
        assertEquals(ContentRange(241356700, 241356799, 241356800), contentRange("bytes 241356700-241356799/241356800"))
        // a server that doesn't say how large the file is
        assertEquals(ContentRange(0, 9, null), contentRange(" bytes 0-9/*"))
        // a part that ends before it begins
        assertNull(contentRange("bytes 9-5/10"))
        assertNull(contentRange(null))
        assertNull(contentRange(""))
        assertNull(contentRange("bytes */10"))
        assertNull(contentRange("items 5-9/10"))
        assertNull(contentRange("bytes 5-9"))
    }
}
