package com.openaxe.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors

/** Shows the web app from the APK's assets and connects it to the C++ bridge. */
class MainActivity : Activity() {
    private var webView: WebView? = null
    private var audioDevices: AndroidAudioDevices? = null
    @Volatile
    private var pendingMicPermission: CompletableFuture<Boolean>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this)
        setContentView(root)
        // Keep the page clear of the system bars, the camera cutout and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) {
            root.addView(
                TextView(this).apply {
                    setText(R.string.webview_too_old)
                    gravity = Gravity.CENTER
                    setPadding(48, 48, 48, 48)
                },
                MATCH_PARENT,
                MATCH_PARENT,
            )
            return
        }

        NativeBridge.setDirs(filesDir.path, cacheDir.path)
        audioDevices = AndroidAudioDevices(this).also { it.start() }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView = WebView(this).also {
            root.addView(it, MATCH_PARENT, MATCH_PARENT)
            setUp(it)
            it.loadUrl("$ORIGIN/index.html")
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_RECORD_AUDIO) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            pendingMicPermission?.complete(granted)
            pendingMicPermission = null
        }
    }

    private fun ensureRecordAudioPermission(): Boolean {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            return true
        }
        val future = CompletableFuture<Boolean>()
        pendingMicPermission = future
        runOnUiThread {
            if (isDestroyed) {
                future.complete(false)
            } else {
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_RECORD_AUDIO)
            }
        }
        return try {
            future.get()
        } catch (_: Exception) {
            false
        }
    }

    // onCreate has checked for the WebView features.
    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    private fun setUp(view: WebView) {
        view.setBackgroundColor(getColor(R.color.openaxe_icon_background))
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            // The layout is sized in pixels; the system font scale would break it.
            textZoom = 100
        }
        view.webViewClient = Client()

        // A message listener rather than addJavascriptInterface, which every frame
        // could call, including the YouTube and SoundCloud players in PLAYER.
        val ours = setOf(ORIGIN)
        WebViewCompat.addWebMessageListener(view, "openAxeNative", ours) { _, message, _, isMainFrame, reply ->
            val data = message.data
            if (isMainFrame && data != null) {
                bridgeThread.execute {
                    val call = JSONObject(data)
                    val method = call.getString("method")
                    val argsBytes = call.getJSONArray("args").toString().toByteArray()
                    val result = dispatchBridgeCall(method, argsBytes)
                    val answer = "${call.getLong("id")}\n${String(result, Charsets.UTF_8)}"
                    runOnUiThread { if (!isDestroyed) reply.postMessage(answer) }
                }
            }
        }
        val polyfill = resources.openRawResource(R.raw.bridge_polyfill).bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(
            view,
            polyfill.replace("__METHODS__", JSONArray(NativeBridge.methodNames()).toString()),
            ours,
        )
    }

    // Stay alive on Back: closing the activity would drop the page and unsaved edits.
    @Deprecated("Deprecated in Java")
    @SuppressLint("GestureBackNavigation")
    override fun onBackPressed() {
        moveTaskToBack(true)
    }

    private fun dispatchBridgeCall(method: String, argsBytes: ByteArray): ByteArray {
        if (method == "openAxe.open") {
            if (!ensureRecordAudioPermission()) {
                val err = JSONObject()
                    .put("ok", false)
                    .put(
                        "error",
                        "Microphone permission is required for guitar input. Allow Microphone access and try again.",
                    )
                    .toString()
                return err.toByteArray(Charsets.UTF_8)
            }
            audioDevices?.sync()
        } else if (method == "openAxe.listDevices") {
            audioDevices?.sync()
        }

        val result = NativeBridge.call(method, argsBytes)

        if (method == "openAxe.start") {
            val ok = try {
                JSONObject(String(result, Charsets.UTF_8)).optBoolean("ok", false)
            } catch (_: Exception) {
                false
            }
            if (ok) AudioForegroundService.start(applicationContext)
        } else if (method == "openAxe.stop" || method == "openAxe.close") {
            AudioForegroundService.stop(applicationContext)
        }
        return result
    }

    override fun onDestroy() {
        audioDevices?.stop()
        audioDevices = null
        pendingMicPermission?.complete(false)
        pendingMicPermission = null
        // The engine outlives the activity; without a page nothing could stop it.
        if (isFinishing) {
            AudioForegroundService.stop(applicationContext)
            bridgeThread.execute { NativeBridge.call("openAxe.stop", "[]".toByteArray()) }
        }
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private inner class Client : WebViewClient() {
        private val assets = WebViewAssetLoader.AssetsPathHandler(this@MainActivity)
        private val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/") { path -> assets.handle("ui/$path") }
            .build()

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            loader.shouldInterceptRequest(request.url)

        // Links to other sites open in the browser, never in place of the app.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame || request.url.host == HOST) return false
            if (request.url.scheme == "https" || request.url.scheme == "http") openInBrowser(request.url)
            return true
        }

        // Android may kill the page's process to free memory. Start over instead of crashing.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }
    }

    private fun openInBrowser(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url))
        } catch (_: ActivityNotFoundException) {
            // No browser installed.
        }
    }

    private companion object {
        // Reserved by Google for this use, so it can never be a real site.
        const val HOST = WebViewAssetLoader.DEFAULT_DOMAIN
        const val ORIGIN = "https://$HOST"
        const val REQ_RECORD_AUDIO = 1001

        // One thread, so calls reach the engine in the order the page made them.
        // Shared by every activity, like the engine.
        val bridgeThread = Executors.newSingleThreadExecutor { Thread(it, "openaxe-bridge") }
    }
}
