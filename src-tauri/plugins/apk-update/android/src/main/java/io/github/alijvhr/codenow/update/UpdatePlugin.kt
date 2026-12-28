// Contract: Android in-app update for CodeNow: find the latest release APK and hand its download to Android's download
// manager, whose notification opens the system installer (which checks the signing key); the next start removes it.
package io.github.alijvhr.codenow.update

import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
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
    private val downloads get() = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    private val saved get() = activity.getSharedPreferences("codenow-update", Context.MODE_PRIVATE)

    // A new start means the downloaded APK was installed or abandoned: drop a finished download and its file.
    override fun load(webView: WebView) {
        val id = saved.getLong("download", -1)
        if (id < 0) return
        val done = downloads.query(DownloadManager.Query().setFilterById(id)).use { cursor ->
            !cursor.moveToFirst() || cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) in
                setOf(DownloadManager.STATUS_SUCCESSFUL, DownloadManager.STATUS_FAILED)
        }
        if (done) {
            downloads.remove(id)
            saved.edit().remove("download").apply()
        }
    }

    private fun open(url: String): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15000
        readTimeout = 60000
        setRequestProperty("User-Agent", "CodeNow")
        setRequestProperty("Accept", "application/vnd.github+json")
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

    // The download manager posts the notification that opens the system installer, so CodeNow itself never
    // holds the install-apps permission; Android asks for it (for Downloads) only when the user installs.
    @Command
    fun install(invoke: Invoke) {
        val url = invoke.parseArgs(InstallArgs::class.java).url
        if (!url.startsWith(DOWNLOADS) || !url.endsWith("/$APK")) return invoke.reject("Not a CodeNow release APK")
        try {
            val previous = saved.getLong("download", -1)
            if (previous >= 0) downloads.remove(previous)
            val id = downloads.enqueue(DownloadManager.Request(Uri.parse(url))
                .setTitle("CodeNow update")
                .setDescription("Tap to install")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, APK))
            saved.edit().putLong("download", id).apply()
            invoke.resolve()
        } catch (error: Exception) {
            invoke.reject(error.message ?: error.toString())
        }
    }
}
