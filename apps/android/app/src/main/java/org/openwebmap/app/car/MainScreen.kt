package org.openwebmap.app.car

import android.Manifest
import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.ActionStrip
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.ParkedOnlyOnClickListener
import androidx.car.app.model.Template
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.openwebmap.app.R

/**
 * The first screen: the map with the position, and the ways to a destination. Before that
 * works, what is missing: a server (set on the phone) or access to the position.
 */
class MainScreen(private val env: CarEnv) : Screen(env.carContext) {
    private val container = env.container

    init {
        lifecycleScope.launch {
            // the server is entered on the phone, maybe while this screen says there is none
            container.settings.prefs.map { it.serverUrl to it.layers.localNames }.distinctUntilChanged().drop(1).collect {
                env.map.applyStyle()
                invalidate()
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                if (container.location.hasPermission) return@repeatOnLifecycle
                // access can also be given in the phone app, which tells nobody here
                while (!container.location.hasPermission) delay(2_000)
                container.navigation.onPermissionChanged()
                invalidate()
            }
        }
    }

    override fun onGetTemplate(): Template = when {
        container.settings.serverUrl.isEmpty() -> message(carContext.getString(R.string.carNoServerText))
            .setIcon(carContext.icon(R.drawable.ic_warning))
            .build()
        !container.location.hasPermission -> message(carContext.getString(R.string.carLocationNeeded))
            .setIcon(carContext.icon(R.drawable.ic_locate))
            .addAction(
                Action.Builder()
                    .setTitle(carContext.getString(R.string.carAllowLocation))
                    // the system asks on the phone's screen: not something to do while driving
                    .setOnClickListener(ParkedOnlyOnClickListener.create(::requestLocation))
                    .build(),
            )
            .build()
        else -> NavigationTemplate.Builder()
            .setActionStrip(
                ActionStrip.Builder()
                    .addAction(
                        Action.Builder().setIcon(carContext.icon(R.drawable.ic_search))
                            .setOnClickListener { screenManager.push(SearchScreen(env)) }.build(),
                    )
                    .addAction(
                        Action.Builder().setIcon(carContext.icon(R.drawable.ic_star))
                            .setOnClickListener { screenManager.push(DestinationsScreen(env)) }.build(),
                    )
                    .build(),
            )
            .setMapActionStrip(mapActionStrip(env))
            .build()
    }

    @Suppress("DEPRECATION") // setTitle, setHeaderAction: their replacement (Header) needs car API 7
    private fun message(text: String) = MessageTemplate.Builder(text)
        .setTitle(carContext.getString(if (container.settings.serverUrl.isEmpty()) R.string.noServerTitle else R.string.appName))
        .setHeaderAction(Action.APP_ICON)

    private fun requestLocation() {
        carContext.requestPermissions(
            listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
        ) { granted, _ ->
            if (granted.isNotEmpty()) container.navigation.onPermissionChanged()
            invalidate()
        }
    }
}
