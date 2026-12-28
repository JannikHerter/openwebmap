package org.openwebmap.app.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import org.openwebmap.app.R
import org.openwebmap.app.core.api.OwnReview
import org.openwebmap.app.core.api.ReviewOriginal
import org.openwebmap.app.core.api.ReviewPhoto
import org.openwebmap.app.core.model.Place

/** A review of this phone in the form, as it was signed. */
@Serializable
data class ReviewEdit(val review: OwnReview, val original: ReviewOriginal)

enum class EditResult { PUBLISHED, UNCHANGED, FAILED }

/** Edit and delete, under a review that a key of this phone signed (web: `OwnReviewActions`). */
@Composable
internal fun OwnReviewActions(vm: AppViewModel, place: Place, review: OwnReview, onEdit: (ReviewEdit) -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    // idle, loading, failed
    var state by remember { mutableStateOf("idle") }
    var asking by remember { mutableStateOf(false) }
    FlowRow {
        TextButton(
            onClick = {
                state = "loading"
                scope.launch {
                    val original = vm.reviewOriginal(review.id)
                    state = if (original == null) "failed" else "idle"
                    if (original != null) onEdit(ReviewEdit(review, original))
                }
            },
            enabled = state != "loading",
            modifier = Modifier.testTag("reviewEdit"),
        ) { Text(stringResource(R.string.reviewEdit)) }
        TextButton(onClick = { asking = true }, Modifier.testTag("reviewDelete")) { Text(stringResource(R.string.reviewDelete)) }
    }
    if (state == "failed") ChangeFailed()
    if (asking) {
        var deleting by remember { mutableStateOf("idle") }
        AlertDialog(
            onDismissRequest = { asking = false },
            title = { Text(stringResource(R.string.reviewDelete)) },
            text = {
                Column {
                    Text(stringResource(R.string.reviewDeleteAsk))
                    if (deleting == "failed") ChangeFailed()
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        deleting = "sending"
                        scope.launch {
                            if (vm.deleteReview(place, review)) {
                                asking = false
                                onDeleted()
                            } else {
                                deleting = "failed"
                            }
                        }
                    },
                    enabled = deleting != "sending",
                    modifier = Modifier.testTag("reviewDeleteConfirm"),
                ) { Text(stringResource(R.string.reviewDelete)) }
            },
            dismissButton = { TextButton(onClick = { asking = false }) { Text(stringResource(R.string.cancel)) } },
            modifier = Modifier.testTag("reviewDeleteAsk"),
        )
    }
}

@Composable
private fun ChangeFailed() =
    Text(stringResource(R.string.reviewChangeFailed), Modifier.padding(top = 4.dp).testTag("reviewChangeFailed"), color = MaterialTheme.colorScheme.error)

/** The reviewer's photos, small; a tap opens one whole. One that doesn't load is left out. */
@Composable
internal fun ReviewPhotos(photos: List<ReviewPhoto>, server: String, load: suspend (String) -> ImageBitmap?) {
    val context = LocalContext.current
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 4.dp).testTag("reviewPhotos"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (photo in photos) key(server, photo.url) {
            var image by remember { mutableStateOf<ImageBitmap?>(null) }
            var missing by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                image = load(photo.url)
                missing = image == null
            }
            if (!missing) {
                Box(Modifier.size(88.dp).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { openPage(context, server + photo.url) }) {
                    Surface(Modifier.matchParentSize(), color = MaterialTheme.colorScheme.surfaceContainerHigh) {}
                    image?.let {
                        Image(it, photo.label ?: stringResource(R.string.reviewPhoto), Modifier.matchParentSize(), contentScale = ContentScale.Crop)
                    }
                }
            }
        }
    }
}

internal suspend fun AppViewModel.reviewPhoto(path: String, server: String): ImageBitmap? = photo(path, 320, server)?.asImageBitmap()
