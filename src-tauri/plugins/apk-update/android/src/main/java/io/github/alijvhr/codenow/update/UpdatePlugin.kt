// Contract: Android in-app update for CodeNow: find the latest release APK, download it into the app cache, open the
// system installer (which checks the signing key), and clear the cache when the app starts again.
package io.github.alijvhr.codenow.update

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.WebView
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

private const val RELEASES = "https://api.github.com/repos/alijvhr/CodeNow/releases/latest"
private const val DOWNLOADS = "https://github.com/alijvhr/CodeNow/releases/download/"
private const val APK = "CodeNow-android-arm64.apk"

@InvokeArg
class InstallArgs {
    lateinit var url: String
}

@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
    private val folder get() = File(activity.cacheDir, "updates")

    // A new start means the downloaded APK was installed or abandoned.
    override fun load(webView: WebView) {
        folder.deleteRecursively()
    }

    private fun open(url: String): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15000
        readTimeout = 60000
        setRequestProperty("User-Agent", "CodeNow")
        setRequestProperty("Accept", if (url == RELEASES) "application/vnd.github+json" else "application/octet-stream")
        if (responseCode !in 200..299) throw Exception("Request failed ($responseCode)")
    }

    @Command
    fun latest(invoke: Invoke) {
        Thread {
            try {
                val release = JSONObject(open(RELEASES).inputStream.bufferedReader().use { it.readText() })
                val tag = release.getString("tag_name")
                val assets = release.getJSONArray("assets")
                val url = (0 until assets.length()).map { assets.getJSONObject(it) }
                    .firstOrNull { it.getString("name") == APK }?.getString("browser_download_url")
                    ?: throw Exception("The latest release has no Android APK")
                invoke.resolve(JSObject().put("version", tag.removePrefix("v")).put("url", url))
            } catch (error: Exception) {
                invoke.reject(error.message ?: error.toString())
            }
        }.start()
    }

    @Command
    fun install(invoke: Invoke) {
        val url = invoke.parseArgs(InstallArgs::class.java).url
        if (!url.startsWith(DOWNLOADS) || !url.endsWith("/$APK")) return invoke.reject("Not a CodeNow release APK")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
            return invoke.reject("Allow CodeNow to install apps, then install the update again.")
        }
        Thread {
            try {
                folder.deleteRecursively()
                folder.mkdirs()
                val file = File(folder, APK)
                open(url).inputStream.use { input -> file.outputStream().use { input.copyTo(it) } }
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
                activity.runOnUiThread {
                    try {
                        activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
                        invoke.resolve()
                    } catch (error: Exception) {
                        invoke.reject(error.message ?: error.toString())
                    }
                }
            } catch (error: Exception) {
                folder.deleteRecursively()
                invoke.reject(error.message ?: error.toString())
            }
        }.start()
    }
}
