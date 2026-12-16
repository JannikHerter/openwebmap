package org.openwebmap.app

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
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

/** Phone UI work and gateway answers on Robolectric's main looper, including worker continuations. */
@RunWith(RobolectricTestRunner::class)
abstract class ViewModelTestBase {
    protected lateinit var app: OwmApp
    protected lateinit var container: AppContainer
    protected lateinit var http: FakeHttp
    protected lateinit var vm: AppViewModel

    @Before
    fun setUpViewModel() {
        app = ApplicationProvider.getApplicationContext()
        http = FakeHttp()
        container = AppContainer(app, http, FakeLocation(), onlineOverride = true, compute = Dispatchers.Main.immediate)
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
