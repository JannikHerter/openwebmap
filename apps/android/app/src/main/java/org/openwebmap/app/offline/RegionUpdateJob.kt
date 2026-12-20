package org.openwebmap.app.offline

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import org.openwebmap.app.OwmApp
import java.util.concurrent.TimeUnit

/** Android owns the lifetime of background transfers. Partial files resume on a later run. */
class RegionUpdateJob : JobService() {
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = (application as OwmApp).container
        val server = app.settings.serverUrl
        // Dispatch after onStartJob returns, even if there's nothing left to do.
        running = app.scope.launch(Dispatchers.Main) {
            val run = coroutineContext.job
            // JobScheduler can have an eligible network while the app's default is metered.
            val guard = launch {
                combine(app.settings.prefs, app.connectivity.unmeteredNetwork) { prefs, free ->
                    prefs.autoUpdateRegions && !prefs.offline && prefs.serverUrl == server && free
                }.first { !it }
                run.cancel()
            }
            try {
                app.offline.updateInstalled {
                    val prefs = app.settings.prefs.value
                    prefs.autoUpdateRegions && !prefs.offline && prefs.serverUrl == server && app.connectivity.unmetered()
                }
            } finally {
                guard.cancel()
                if (running === run) {
                    running = null
                    jobFinished(params, false)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        val stopped = running
        running = null
        stopped?.cancel()
        return false // Keep the normal periodic schedule.
    }

    companion object {
        private const val ID = 23

        internal fun schedule(context: Context, enabled: Boolean) {
            val scheduler = context.getSystemService(JobScheduler::class.java)
            // Replacing a job at process start would stop the very job that started us.
            val scheduled = scheduler.getPendingJob(ID) != null
            if (scheduled == enabled) return
            if (!enabled) return scheduler.cancel(ID)
            scheduler.schedule(
                JobInfo.Builder(ID, ComponentName(context, RegionUpdateJob::class.java))
                    .setPeriodic(TimeUnit.DAYS.toMillis(1))
                    .setPersisted(true)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                    .setRequiresCharging(true)
                    .setRequiresStorageNotLow(true)
                    .build(),
            )
        }
    }
}
