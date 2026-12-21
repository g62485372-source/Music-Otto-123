plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Интерфейс плеера берём из windows/renderer: один код на ПК и на телефоне.
val playerAssets = layout.buildDirectory.dir("generated/player-assets")
val copyPlayer = tasks.register<Copy>("copyPlayer") {
    from(file("../../windows/renderer"))
    into(playerAssets.map { it.dir("player") })
}
tasks.named("preBuild") { dependsOn(copyPlayer) }

android {
    sourceSets.getByName("main").assets.srcDir(playerAssets)
    namespace = "com.ottomusic.server"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.ottomusic.server"
        minSdk = 30
        targetSdk = 36
        versionCode = 45
        versionName = "0.15.0"
    }

    // Фиксированный ключ, чтобы новые сборки ставились поверх старых без удаления приложения.
    signingConfigs {
        getByName("debug") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    implementation("androidx.media3:media3-exoplayer:1.11.1")
}
