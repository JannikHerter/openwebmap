package org.openwebmap.app.car

import androidx.car.app.Screen
import androidx.car.app.model.Action
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Template
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.nav.TripQuestion

/** "Continue to X?" after the app was killed on the way: the phone's question, answered on either. */
class ContinueTripScreen(private val env: CarEnv) : Screen(env.carContext) {
    private val keeper = env.container.tripKeeper

    init {
        lifecycleScope.launch {
            // (a trip that goes on brings its own screen, which closes this one)
            keeper.question.collect { if (it == null && env.drive == null) finish() else invalidate() }
        }
    }

    @Suppress("DEPRECATION") // setTitle, setHeaderAction: their replacement (Header) needs car API 7
    override fun onGetTemplate(): Template {
        val question = keeper.question.value
        val destination = question?.trip?.destination
        val template = MessageTemplate.Builder(
            when {
                question?.status == TripQuestion.Status.FAILED -> carContext.getString(R.string.routeError)
                destination == null || destination.isMyLocation -> carContext.getString(R.string.continueToStart)
                else -> carContext.getString(R.string.continueTo, destination.name.forCar())
            },
        )
            .setTitle(carContext.getString(R.string.tripInterrupted))
            .setHeaderAction(Action.BACK)
        if (question == null || question.status == TripQuestion.Status.ROUTING) return template.setLoading(true).build()
        return template
            .addAction(Action.Builder().setTitle(carContext.getString(R.string.start)).setOnClickListener(keeper::goOn).build())
            .addAction(Action.Builder().setTitle(carContext.getString(R.string.stopNavigation)).setOnClickListener(keeper::end).build())
            .build()
    }
}
