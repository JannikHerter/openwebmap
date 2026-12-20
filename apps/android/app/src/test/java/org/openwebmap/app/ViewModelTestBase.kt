package org.openwebmap.app

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Before
import org.junit.runner.RunWith
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.ui.AppViewModel
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/** By default both UI work and gateway answers use Robolectric's main looper. */
@RunWith(RobolectricTestRunner::class)
abstract class ViewModelTestBase {
    protected open val worker: CoroutineDispatcher get() = Dispatchers.Main.immediate
    protected lateinit var app: OwmApp
    protected lateinit var container: AppContainer
    protected lateinit var http: FakeHttp
    protected lateinit var vm: AppViewModel

    @Before
    fun setUpViewModel() {
        app = ApplicationProvider.getApplicationContext()
        http = FakeHttp()
        container = AppContainer(app, http, FakeLocation(), onlineOverride = true, compute = worker)
        app.containerOverride = container
        vm = AppViewModel(app)
    }

    protected fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @After
    fun tearDownViewModel() {
        vm.viewModelScope.cancel()
        container.scope.cancel()
        app.containerOverride = null
    }
}
