plugins {
    id("com.android.application")
}

val repoRoot = rootDir.resolve("../..")
// The root VERSION file is the one source of truth, as for every other package.
val appVersion = providers.fileContents(layout.projectDirectory.file("../../../VERSION")).asText.get().trim()
val (major, minor, patch) = appVersion.split("-")[0].split(".").map(String::toInt)

android {
    namespace = "com.openaxe.android"
    compileSdk = 36
    buildToolsVersion = "36.0.0"
    ndkVersion = "30.0.16248370"

    defaultConfig {
        applicationId = "com.openaxe.android"
        minSdk = 29
        targetSdk = 36
        versionName = appVersion
        versionCode = major * 1_000_000 + minor * 1_000 + patch

        ndk {
            // Phones, and the emulator on Intel machines.
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
        externalNativeBuild {
            cmake {
                arguments += "-DANDROID_STL=c++_static"
                targets += "openaxe_android"
            }
        }
    }

    val keystorePath = System.getenv("OPENAXE_KEYSTORE_PATH")
    val hasReleaseSigning = !keystorePath.isNullOrBlank() && file(keystorePath).exists()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = System.getenv("OPENAXE_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("OPENAXE_KEY_ALIAS")
                keyPassword = System.getenv("OPENAXE_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            externalNativeBuild {
                // An unoptimised engine can't keep up with real-time audio;
                // match Release's -O3 for Eigen/NAM WaveNet while keeping symbols.
                cmake {
                    arguments += listOf(
                        "-DCMAKE_BUILD_TYPE=RelWithDebInfo",
                        "-DCMAKE_CXX_FLAGS_RELWITHDEBINFO=-O3 -g -DNDEBUG",
                    )
                }
            }
        }
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            // Any CMake on the PATH, so the SDK's own old copy isn't needed.
            version = "3.24.0+"
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The launcher icons that scripts/gen-brand-icons.mjs writes.
    sourceSets["main"].res.directories.add("../OpenAxe/res")
}

dependencies {
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.15.0")
}

/** Puts the built web app into the APK, under assets/ui. */
abstract class CopyWebUi : DefaultTask() {
    @get:Internal
    abstract val dist: DirectoryProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    val distFiles: FileTree
        get() = dist.asFileTree.matching { exclude("_*", "**/.*") }

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @get:Inject
    abstract val fs: FileSystemOperations

    @TaskAction
    fun copy() {
        if (!dist.file("index.html").get().asFile.exists()) {
            throw GradleException("No web build in ${dist.get()}. Run `pnpm build` at the repo root first.")
        }
        fs.sync {
            from(distFiles)
            into(output.dir("ui"))
        }
    }
}

val copyWebUi = tasks.register<CopyWebUi>("copyWebUi") {
    dist = repoRoot.resolve("apps/web/dist")
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(copyWebUi, CopyWebUi::output)
    }
}
