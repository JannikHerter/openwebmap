package org.openwebmap.app.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities

@RunWith(RobolectricTestRunner::class)
class ConnectivityTest {
    @Test
    fun `only a fast unmetered network without Data Saver gets a whole ride for the tab`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val manager = checkNotNull(context.getSystemService(ConnectivityManager::class.java))
        val network = checkNotNull(manager.activeNetwork)
        val caps = ShadowNetworkCapabilities.newInstance()
        val link = shadowOf(caps)
        link.addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        link.addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        link.addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        shadowOf(manager).setNetworkCapabilities(network, caps)
        shadowOf(manager).setRestrictBackgroundStatus(ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED)
        val connection = Connectivity(context)
        assertFalse(connection.allowsFullRide()) // no bandwidth estimate
        link.setLinkDownstreamBandwidthKbps(1_500)
        assertFalse(connection.allowsFullRide())
        link.setLinkDownstreamBandwidthKbps(12_000)
        assertTrue(connection.allowsFullRide())
        link.removeCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        assertFalse(connection.allowsFullRide())
        link.addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        link.removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        assertFalse(connection.allowsFullRide())
        link.addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        shadowOf(manager).setRestrictBackgroundStatus(ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED)
        assertFalse(connection.allowsFullRide())
    }
}
