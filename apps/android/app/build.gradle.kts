import groovy.json.JsonSlurper
import java.net.URI
import java.security.MessageDigest
import java.util.Properties
import java.util.zip.ZipFile
import javax.inject.Inject

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.aboutlibraries.android)
}

/**
 * The OpenWebMap server (gateway) a build talks to until the user enters another one in the
 * settings. Debug builds use the local stack through `adb reverse tcp:8080 tcp:8080`
 * (emulators and phones alike). A release uses the project's public server, or the one it is
 * built with (`-Powm.serverUrl=https://maps.example.org`; `-Powm.serverUrl=` for none). The
 * settings' imprint and privacy links point to this server too.
 */
val releaseServerUrl = providers.gradleProperty("owm.serverUrl").orElse("https://openwebmap.org")

/**
 * The host whose links (`?place=`, `?live=`, `#import=`) the app opens (docs/android.md#links):
 * verified App Links when that server serves the app's /.well-known/assetlinks.json. A release
 * without a server names a host that can't exist.
 */
val releaseLinkHost = releaseServerUrl.map { url -> url.takeIf { it.isNotEmpty() }?.let { URI(it).host } ?: "openwebmap.invalid" }

/**
 * Release signing (docs/android.md#release-signing): a properties file outside the repository
 * with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. `-Powm.signing=<file>`,
 * by default `~/.config/openwebmap/android-signing.properties`. Without it (CI, other
 * machines) the release APK stays unsigned.
 */
/**
 * The update check (docs/android.md#updates): the APK published on GitHub asks its server about
 * once a day for a newer version, and downloads and hands it to Android's installer when the
 * user taps the notification. `-Powm.updater=true`, for that APK only: F-Droid and Google Play
 * update the app themselves, and Google Play forbids an app to install its own updates. Without
 * it the build has no permission to install apps, and the update check never runs
 * (BuildConfig.UPDATER is false).
 */
val updater = providers.gradleProperty("owm.updater").map { it.toBoolean() }.orElse(false).get()

val signingFile = file(
    providers.gradleProperty("owm.signing")
        .orElse(System.getProperty("user.home") + "/.config/openwebmap/android-signing.properties")
        .get(),
)
val signingProps = signingFile.takeIf { it.isFile }?.let { f ->
    Properties().apply { f.inputStream().use { load(it) } }
}

// Only the terrain viewer needs GL JS. The two distribution modules already bundle their
// dependencies. Leave the sources, development build and source maps out of the APK.
val terrainRenderer = configurations.create("terrainRenderer") { isTransitive = false }

abstract class TerrainAssets : DefaultTask() {
    @get:Classpath abstract val renderer: ConfigurableFileCollection
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val changes: RegularFileProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun extract() {
        val dir = output.dir("terrain").get().asFile.apply { mkdirs() }
        // The web exporter records just the inserted strings and the ranges
        // to retain. Check both ends, including the exact upstream package.
        val edits = JsonSlurper().parse(changes.get().asFile, "UTF-8") as Map<*, *>
        fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHexString()
        ZipFile(renderer.singleFile).use { jar ->
            for (file in listOf("dist/maplibre-gl.mjs", "dist/maplibre-gl-worker.mjs", "LICENSE.txt")) {
                val entry = jar.entries().asSequence().single { it.name.endsWith("/$file") }
                val name = file.substringAfterLast('/')
                val source = jar.getInputStream(entry).use { it.readBytes() }
                val out = dir.resolve(name)
                if (name == "LICENSE.txt") {
                    out.writeBytes(source)
                    continue
                }
                val change = edits[name] as Map<*, *>
                check(hash(source) == change["source"]) { "MapLibre GL JS changed. Align the web and Android versions and export-native-style again." }
                val original = source.decodeToString()
                val code = buildString {
                    for (edit in change["edits"] as List<*>) when (edit) {
                        is String -> append(edit)
                        is List<*> -> append(original, edit[0] as Int, edit[1] as Int)
                        else -> error("Invalid renderer edit")
                    }
                }.encodeToByteArray()
                check(hash(code) == change["result"]) { "Inconsistent terrain renderer, run export-native-style" }
                out.writeBytes(code)
            }
        }
    }
}

/**
 * The languages that may miss texts (docs/i18n.md#languages-that-may-miss-texts), without the
 * texts that no longer fit the English ones: a branch that changes or removes a text needn't touch
 * them, and none can break the build or, by asking for more than the app passes, crash it.
 */
abstract class FittingTranslations : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val english: RegularFileProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val translations: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    /** A string or plurals as written, and its texts by plural form ("other" for a string). */
    private class Entry(val tag: String, val xml: String, val texts: Map<String, String>)

    private fun entries(file: File): Map<String, Entry> =
        Regex("""<(string|plurals) name="(\w+)"([^>]*)>([\s\S]*?)</\1>""")
            .findAll(file.readText().replace(Regex("<!--[\\s\\S]*?-->"), ""))
            .filter { "translatable=\"false\"" !in it.groupValues[3] }
            .associate { found ->
                val (tag, name, _, body) = found.destructured
                val items = Regex("""<item quantity="(\w+)">([\s\S]*?)</item>""").findAll(body)
                name to Entry(tag, found.value, if (tag == "string") mapOf("other" to body) else items.associate { it.groupValues[1] to it.groupValues[2] })
            }

    /** What a text asks for: "%1$s", "%d". A "%" on its own counts too: it crashes a text with others. */
    private fun asks(text: String) = Regex("""%(?:%|(?:\d+\$)?[-.\d]*[a-z])?""").findAll(text).map { it.value }.sorted().toList()

    private fun fits(english: Entry?, own: Entry) = english != null && english.tag == own.tag && "other" in own.texts &&
        own.texts.all { (form, text) -> asks(text) == asks(english.texts[form] ?: english.texts.getValue("other")) }

    @TaskAction fun filter() {
        val wanted = entries(english.get().asFile)
        val out = output.get().asFile.apply { deleteRecursively() }
        for (folder in translations.get().asFile.listFiles { f -> f.isDirectory }.orEmpty()) {
            val fitting = entries(folder.resolve("strings.xml")).filter { (name, own) -> fits(wanted[name], own) }
            out.resolve(folder.name).apply { mkdirs() }.resolve("strings.xml").writeText(
                fitting.values.joinToString("\n", "<resources xmlns:tools=\"http://schemas.android.com/tools\">\n", "\n</resources>\n") { it.xml },
            )
        }
    }
}

/**
 * The logic shared with the web app, in Rust: engine/build.sh compiles it, or takes what it has
 * compiled of these sources before. Without Rust on this computer it does so in Docker.
 */
abstract class EngineLibrary @Inject constructor(private val processes: ExecOperations) : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    /** "android" or "host" */
    @get:Input abstract val target: Property<String>
    @get:Internal abstract val ndk: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun build() {
        processes.exec {
            commandLine(script.get().asFile.path, target.get(), output.get().asFile.path)
            ndk.orNull?.let { environment("ANDROID_NDK_HOME", it.asFile.path) }
        }
    }
}

val engine = rootProject.layout.projectDirectory.dir("../../engine")
fun EngineLibrary.from(kind: String) {
    script = engine.file("build.sh")
    sources.from(engine.files("build.sh", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml"), engine.dir("crates"))
    target = kind
}
val hostEngine = tasks.register<EngineLibrary>("hostEngine") {
    from("host")
    output = layout.buildDirectory.dir("engine/host")
}

androidComponents.onVariants { variant ->
<<<<<<< HEAD
    val native = tasks.register<EngineLibrary>("${variant.name}Engine") {
        from("android")
        ndk = androidComponents.sdkComponents.ndkDirectory
    }
    variant.sources.jniLibs?.addGeneratedSourceDirectory(native, EngineLibrary::output)
    val assets = tasks.register<TerrainAssets>("${variant.name}TerrainAssets") { renderer.from(terrainRenderer) }
=======
    val assets = tasks.register<TerrainAssets>("${variant.name}TerrainAssets") {
        renderer.from(terrainRenderer)
        changes.set(layout.projectDirectory.file("terrain.json"))
    }
>>>>>>> t3/search-small-tables
    variant.sources.assets?.addGeneratedSourceDirectory(assets, TerrainAssets::output)
    val fitting = tasks.register<FittingTranslations>("${variant.name}Translations") {
        english = file("src/main/res/values/strings.xml")
        translations = file("src/main/translations")
    }
    variant.sources.res?.addGeneratedSourceDirectory(fitting, FittingTranslations::output)
}

android {
    namespace = "org.openwebmap.app"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "org.openwebmap.app"
        minSdk = 26
        targetSdk = 37
        versionCode = 12
        versionName = "0.11.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("boolean", "UPDATER", updater.toString())
        // The routing engine for offline use (Valhalla) comes with native code for four
        // kinds of processor at 6–8 MB each (stripped): 64-bit ARM (phones), 32-bit ARM (old
        // phones) and x86_64 (emulators) are enough.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }
    // the update check's permission and file provider (src/updater), in both build types
    if (updater) {
        for (buildType in listOf("debug", "release")) {
            sourceSets.getByName(buildType) {
                manifest.srcFile("src/updater/AndroidManifest.xml")
                res.directories.add("src/updater/res")
            }
        }
    }
    // needed to strip the debug symbols off that native code (127 MB per processor otherwise)
    ndkVersion = "29.0.14206865"

    // The device benchmark replays the same routes and traffic as the JVM tests.
    sourceSets.getByName("androidTest").assets.directories.add("src/test/resources")
    // The fakes and helpers of the app's UI tests, for those on the JVM and those on a device.
    for (tests in listOf("test", "androidTest")) sourceSets.getByName(tests).kotlin.directories.add("src/uiTest/java")

    signingConfigs {
        if (signingProps != null) {
            create("release") {
                storeFile = file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            buildConfigField("String", "DEFAULT_SERVER_URL", "\"http://localhost:8080\"")
            // (the local stack's links, e.g. `adb shell am start -d "http://localhost:8080/?place=…"`)
            manifestPlaceholders["linkHost"] = "localhost"
            // (no web domain to vouch for the app)
            manifestPlaceholders["linkVerify"] = "false"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingProps != null) signingConfig = signingConfigs.getByName("release")
            buildConfigField("String", "DEFAULT_SERVER_URL", "\"${releaseServerUrl.get()}\"")
            manifestPlaceholders["linkHost"] = releaseLinkHost.get()
            manifestPlaceholders["linkVerify"] = "true"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    androidResources {
        generateLocaleConfig = true
    }

    // no Google dependency metadata blob in the APK (F-Droid)
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    lint {
        // android.util.Log is fine here (Timber only comes along with MapLibre); new versions
        // are a matter for dependency updates, not for every build
        disable += setOf("LogNotTimber", "AndroidGradlePluginVersion", "NewerVersionAvailable", "GradleDependency")
        // some languages may miss texts (docs/i18n.md): scripts/i18n/translations.test.ts checks
        // that the others are complete
        disable += setOf("MissingTranslation", "ExtraTranslation")
        warningsAsErrors = true
        // what a push to a pull request leaves to the merge train and main (ci.yml, docs/development.md#ci-runners)
        ignoreTestSources = providers.gradleProperty("owm.quick").isPresent
    }

    testOptions {
        unitTests {
            isReturnDefaultValues = true
            // Robolectric (the Android Auto screens) reads the merged resources
            isIncludeAndroidResources = true
            all {
                // the recorded answers that the UI tests here share with those on a device
                it.dependsOn(hostEngine)
                it.inputs.dir(hostEngine.flatMap { task -> task.output }).withPropertyName("engine").withPathSensitivity(PathSensitivity.NONE)
                it.systemProperty("java.library.path", layout.buildDirectory.dir("engine/host").get().asFile.path)
                // (a library belongs to one class loader, and Robolectric makes its own)
                it.systemProperty("org.robolectric.packagesToNotAcquire", "org.openwebmap.app.core.engine.Native")
                it.inputs.dir("src/androidTest/assets").withPropertyName("recordedAnswers").withPathSensitivity(PathSensitivity.RELATIVE)
                if (providers.gradleProperty("owm.quick").isPresent) it.filter.excludeTestsMatching("*.AppFlowTabletTest")
                // Three processes at a time: a fourth only adds another start of Robolectric
                // (~4 s of CPU each) on the 4 cores CI has. They live for seconds, so compiling
                // code quickly pays off more than compiling it well (C1 only), and a collector
                // without threads of its own leaves the cores to the tests. With C1 alone Java keeps
                // only 48 MB for compiled code instead of 240, and the UI tests need about 60. Once
                // that is full, Java can't link the calls Robolectric redirects either
                // ("InternalError: no such method: MethodHandle.linkToVirtual"): a test then hangs.
                it.maxParallelForks = (Runtime.getRuntime().availableProcessors() - 1).coerceIn(1, 3)
                // Not for the hour-long offline search eval (OfflineEvalServer), which measures speed.
                if (providers.environmentVariable("OWM_EVAL_SERVER").orNull != "1") {
                    it.jvmArgs("-XX:TieredStopAtLevel=1", "-XX:ReservedCodeCacheSize=240m", "-XX:+UseSerialGC")
                }
            }
        }
    }
}

/**
 * The licences of the libraries in the APK (Settings → Open-source licences): AboutLibraries
 * reads them from the libraries' Maven metadata at build time and puts them into the APK as
 * res/raw/aboutlibraries.json; nothing of it runs in the app. The licence texts come from
 * aboutlibraries/licenses (upstream notices, see docs/android.md) instead of the network. A
 * library under another licence fails the build: add its text there and its id below. Code of
 * other projects ported into ours (no Maven library) is listed in aboutlibraries/libraries.
 */
aboutLibraries {
    offlineMode = true
    collect {
        configPath = file("aboutlibraries")
    }
    export {
        // what the screen doesn't show
        excludeFields.addAll("Library.description", "Library.website", "Library.scm", "Library.funding")
    }
    license {
        strictMode = com.mikepenz.aboutlibraries.plugin.StrictMode.FAIL
        allowedLicenses.addAll("Apache-2.0", "MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC")
    }
}

/**
 * What the UI tests download beyond the build itself: the test APK's libraries and UTP, the
 * runner Gradle starts for them. CI's android job resolves them (ci.yml), so
 * they are in the Gradle cache entry it saves, which android-ui.yml only reads: fetched from
 * Maven Central on every run of both devices, they failed the UI tests with 429 (Too Many
 * Requests) when several PRs pushed at once. Only the files: a pull request's android job
 * doesn't build the test APK, and so doesn't need their transforms.
 */
tasks.register("resolveUiTestDependencies") {
    // the downloaded libraries only: the classpaths also hold the app itself
    val downloaded = { configuration: String ->
        configurations.named(configuration).map { classpath ->
            classpath.incoming.artifactView {
                componentFilter { it is org.gradle.api.artifacts.component.ModuleComponentIdentifier }
            }.files
        }
    }
    val uiTestDependencies = files(
        downloaded("debugAndroidTestCompileClasspath"),
        downloaded("debugAndroidTestRuntimeClasspath"),
        downloaded("unified-test-platform-gradle-work-action"),
    )
    inputs.files(uiTestDependencies)
    doLast { logger.lifecycle("${uiTestDependencies.files.size} files of the UI tests resolved") }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        optIn.add("androidx.compose.material3.ExperimentalMaterial3Api")
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.service)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    debugImplementation(libs.androidx.compose.ui.tooling)

    // hinge and fold state of foldables
    implementation(libs.androidx.window)
    // Android Auto
    implementation(libs.androidx.car.app)
    // the map; its OkHttp is also our HTTP client
    implementation(libs.maplibre)
    terrainRenderer(libs.maplibreGlJs)
    implementation(libs.okhttp)
    // the zones' Brotli copy is half their gzip size (OkHttpApi)
    implementation(libs.okhttp.brotli)
    // routes computed on the phone, from a downloaded region (offline): Valhalla itself
    implementation(libs.valhalla.mobile)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.androidx.car.app.testing)
    // the app's screens on the JVM (uitest/)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(libs.androidx.test.espresso.core)

    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    // (already there through the Compose test rule; named for closeSoftKeyboard, which waits for the keyboard)
    androidTestImplementation(libs.androidx.test.espresso.core)
    androidTestImplementation(libs.kotlinx.coroutines.test)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
