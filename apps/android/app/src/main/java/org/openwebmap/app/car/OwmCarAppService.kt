package org.openwebmap.app.car

import android.annotation.SuppressLint
import androidx.car.app.CarAppService
import androidx.car.app.Session
import androidx.car.app.validation.HostValidator
import org.openwebmap.app.BuildConfig

/** The entry point for Android Auto: the car's host binds to it and gets a session per screen. */
class OwmCarAppService : CarAppService() {
    /**
     * Who may show our screens (and with them where the driver goes): the known Android Auto
     * and Android Automotive hosts. Debug builds take any host (test hosts are not on that
     * list), as the library's own samples do; a debug build is not what users install.
     */
    // the library's list of known hosts is "private" to lint, and what its documentation says to use
    @SuppressLint("PrivateResource")
    override fun createHostValidator(): HostValidator =
        if (BuildConfig.DEBUG) HostValidator.ALLOW_ALL_HOSTS_VALIDATOR
        else HostValidator.Builder(applicationContext)
            .addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample)
            .build()

    override fun onCreateSession(): Session = OwmCarSession()
}
