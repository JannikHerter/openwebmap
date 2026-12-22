import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.zip.ZipInputStream

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

/**
 * The Maven repository with our build of MapLibre (maplibre/, ADR 0021): what maplibre/build.sh built
 * here, else the archive CI published for these patches. It is kept in Gradle's home for all worktrees
 * and only used when it is the one maplibre/archive.sha256 names.
 */
abstract class MapLibreRepository : ValueSource<String, MapLibreRepository.Parameters> {
    interface Parameters : ValueSourceParameters {
        val version: Property<String>
        val checksums: Property<String>
        val localBuild: DirectoryProperty
        val store: DirectoryProperty
    }

    override fun obtain(): String {
        val version = parameters.version.get()
        val local = parameters.localBuild.get().asFile
        if (local.resolve("org/maplibre/gl/android-sdk/$version").isDirectory) return local.path

        val archive = "maplibre-$version.zip"
        val sha256 = parameters.checksums.get().lines().map { it.trim().split(Regex("\\s+")) }.find { it.last() == archive }?.first()
            ?: throw GradleException("maplibre/archive.sha256 doesn't name $archive (docs/android.md#our-maplibre)")
        val store = parameters.store.get().asFile.apply { mkdirs() }
        val repository = store.resolve(sha256)
        if (repository.isDirectory) return repository.path

        val url = "https://github.com/JannikHerter/openwebmap/releases/download/maplibre-$version/$archive"
        val bytes = try {
            URI(url).toURL().openConnection().apply { connectTimeout = 30_000; readTimeout = 60_000 }.getInputStream().use { it.readBytes() }
        } catch (e: java.io.IOException) {
            throw GradleException("Could not download our MapLibre from $url. Build it with maplibre/build.sh instead?", e)
        }
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        if (actual != sha256) throw GradleException("$url has the SHA-256 $actual, not $sha256 (maplibre/archive.sha256)")

        // unpacked beside its place and then moved, so builds of other worktrees never see half of it
        val unpacked = Files.createTempDirectory(store.toPath(), "unpacking")
        ZipInputStream(bytes.inputStream()).use { zip ->
            generateSequence { zip.nextEntry }.forEach { entry ->
                val target = unpacked.resolve(entry.name).normalize()
                check(target.startsWith(unpacked)) { "$archive: ${entry.name}" }
                if (entry.isDirectory) Files.createDirectories(target) else {
                    Files.createDirectories(target.parent)
                    Files.copy(zip, target)
                }
            }
        }
        try {
            Files.move(unpacked, repository.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (e: java.io.IOException) {
            unpacked.toFile().deleteRecursively()
            if (!repository.isDirectory) throw e
        }
        return repository.path
    }
}

val mapLibreVersion = Regex("(?m)^maplibre = \"(.+)\"").find(
    providers.fileContents(layout.rootDirectory.file("gradle/libs.versions.toml")).asText.get(),
)!!.groupValues[1]

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        // first and alone for this version; MapLibre's own releases (without "-owm.") come from Maven Central
        if ("-owm." in mapLibreVersion) {
            val repository = providers.of(MapLibreRepository::class) {
                parameters {
                    version = mapLibreVersion
                    checksums = providers.fileContents(layout.rootDirectory.file("maplibre/archive.sha256")).asText
                    localBuild = layout.rootDirectory.dir("maplibre/build/repository")
                    store = gradle.gradleUserHomeDir.resolve("owm-maplibre")
                }
            }.get()
            exclusiveContent {
                forRepository { maven { name = "ourMapLibre"; url = uri(repository) } }
                filter { includeVersion("org.maplibre.gl", "android-sdk", mapLibreVersion) }
            }
        }
        google()
        mavenCentral()
    }
}

rootProject.name = "OpenWebMap"
include(":app")
