package org.openwebmap.app

import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.car.FakeHttp
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.api.ApiException
import org.robolectric.RobolectricTestRunner
import kotlin.coroutines.CoroutineContext

@RunWith(RobolectricTestRunner::class)
class UiWorkTest {
    @Test
    fun `a queued worker failure only reaches the screen if its request is still current`() = runTest {
        val queue = ArrayDeque<Runnable>()
        val worker = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { queue.add(block) }
        }
        val container = AppContainer(
            ApplicationProvider.getApplicationContext(), FakeHttp(), FakeLocation(), onlineOverride = true, compute = worker,
        )
        try {
            val errors = mutableListOf<String?>()
            for (name in listOf("old", "new")) {
                val request = launch(start = CoroutineStart.UNDISPATCHED) {
                    try {
                        container.computeForServer<Unit>(container.settings.serverUrl) { throw ApiException(name) }
                    } catch (e: ApiException) {
                        errors += e.message
                    }
                }
                // The worker has thrown, but its continuation on the UI thread is still queued.
                queue.removeFirst().run()
                if (name == "old") request.cancel()
                request.join()
            }
            assertEquals(listOf("new"), errors)
        } finally {
            container.scope.cancel()
        }
    }
}
