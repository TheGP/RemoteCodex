plugins {
    id("com.android.application") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "2.2.21"
}

android {
    namespace = "com.thegp.remotecodex"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.thegp.remotecodex"
        minSdk = 29
        targetSdk = 36
        versionCode = providers.gradleProperty("releaseVersionCode").orNull?.toInt() ?: 1
        versionName = providers.gradleProperty("releaseVersion").orNull ?: "0.1.0-dev"
    }

    val keyPath = System.getenv("REMOTE_CODEX_ANDROID_KEYSTORE")
    if (!keyPath.isNullOrBlank()) {
        signingConfigs.create("githubRelease") {
            storeFile = file(keyPath)
            storePassword = System.getenv("REMOTE_CODEX_ANDROID_STORE_PASSWORD")
            keyAlias = System.getenv("REMOTE_CODEX_ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("REMOTE_CODEX_ANDROID_KEY_PASSWORD")
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("githubRelease")
    }

    buildTypes.getByName("release") {
        isMinifyEnabled = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

val rendererRoot = rootProject.projectDir.parentFile
val rendererAssets = tasks.register<Sync>("stageRendererAssets") {
    into(layout.buildDirectory.dir("generated/renderer"))
    from(rendererRoot) {
        include("index.html", "style.css", "renderer.js", "path-mapping.js", "assets/completion.wav",
            "node_modules/marked/lib/marked.umd.js", "node_modules/dompurify/dist/purify.min.js")
        filesMatching("index.html") {
            filter { line: String ->
                if (line.contains("src=\"renderer.js\"")) {
                    "  <link rel=\"stylesheet\" href=\"android.css\">\n  <script src=\"android.js\" defer></script>\n" + line
                } else line
            }
        }
    }
    from(rootProject.file("web"))
    doFirst {
        check(File(rendererRoot, "node_modules/marked/lib/marked.umd.js").isFile) { "Run npm ci in the repository root." }
    }
}

android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/renderer"))
tasks.named("preBuild").configure { dependsOn(rendererAssets) }

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.github.mwiede:jsch:2.28.9")
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")
}
