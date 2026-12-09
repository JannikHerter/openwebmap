package org.openwebmap.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The libraries in the APK and their licences (Settings → Open-source licences), from
 * res/raw/aboutlibraries.json, which the AboutLibraries Gradle plugin writes at build time
 * (app/build.gradle.kts).
 */
data class LicenceGroup(val id: String, val name: String, val text: String, val libraries: List<LibraryInfo>)

data class LibraryInfo(val id: String, val name: String, val version: String, val by: String?)

@Serializable
private data class Definitions(val libraries: List<Library> = emptyList(), val licenses: Map<String, License> = emptyMap())

@Serializable
private data class Library(
    val uniqueId: String,
    val name: String? = null,
    val artifactVersion: String? = null,
    val organization: Named? = null,
    val developers: List<Named> = emptyList(),
    val licenses: List<String> = emptyList(),
)

@Serializable
private data class Named(val name: String? = null)

@Serializable
private data class License(val name: String? = null, val content: String? = null)

private val json = Json { ignoreUnknownKeys = true }

/** The libraries grouped by licence (most libraries first), each licence's text once. */
fun parseLicences(text: String): List<LicenceGroup> {
    val defs = json.decodeFromString<Definitions>(text)
    return defs.libraries
        .flatMap { lib -> lib.licenses.map { it to lib } }
        .groupBy({ it.first }, { it.second })
        .map { (id, libs) ->
            val licence = defs.licenses[id]
            LicenceGroup(
                id = id,
                name = licence?.name ?: id,
                text = licence?.content.orEmpty(),
                libraries = libs.map { lib ->
                    LibraryInfo(
                        id = lib.uniqueId,
                        name = lib.name?.takeIf { it.isNotBlank() } ?: lib.uniqueId,
                        version = lib.artifactVersion.orEmpty(),
                        by = lib.organization?.name?.takeIf { it.isNotBlank() }
                            ?: lib.developers.mapNotNull { d -> d.name?.takeIf { it.isNotBlank() } }
                                .takeIf { it.isNotEmpty() }?.joinToString(", "),
                    )
                }.sortedBy { it.name.lowercase() },
            )
        }
        .sortedWith(compareByDescending<LicenceGroup> { it.libraries.size }.thenBy { it.name })
}
