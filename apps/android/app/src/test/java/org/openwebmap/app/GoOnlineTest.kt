package org.openwebmap.app

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.ui.AppViewModel

/** The map's offline badge switches offline mode off, when there is a connection to go back to. */
class GoOnlineTest : ViewModelTestBase() {
    @Test
    fun offlineModeWithAConnectionCanBeSwitchedOffFromTheMap() {
        idle()
        assertFalse(vm.ui.value.canGoOnline)
        vm.setOfflineMode(true)
        idle()
        assertTrue(vm.ui.value.offline)
        assertTrue(vm.ui.value.canGoOnline)
        // clearing the panels keeps it, as it keeps the badge
        vm.home()
        idle()
        assertTrue(vm.ui.value.canGoOnline)
        vm.setOfflineMode(false)
        idle()
        assertFalse(vm.ui.value.offline)
        assertFalse(vm.ui.value.canGoOnline)
    }

    @Test
    fun withoutAConnectionThereIsNothingToSwitch() {
        val unconnected = AppContainer(app, FakeHttp(), FakeLocation(), onlineOverride = false, compute = worker)
        app.containerOverride = unconnected
        val offlineVm = AppViewModel(app)
        try {
            idle()
            assertTrue(offlineVm.ui.value.offline)
            assertFalse(offlineVm.ui.value.canGoOnline)
            // offline mode on as well: still no connection to go back to
            offlineVm.setOfflineMode(true)
            idle()
            assertTrue(offlineVm.ui.value.offline)
            assertFalse(offlineVm.ui.value.canGoOnline)
        } finally {
            offlineVm.viewModelScope.cancel()
            unconnected.scope.cancel()
        }
    }
}
