package com.openaxe.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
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

/** Shows the web app from the APK's assets and connects it to the C++ bridge. */
class MainActivity : Activity() {
    private var webView: WebView? = null
    private var audioDevices: AndroidAudioDevices? = null
    private var midiInput: AndroidMidiInput? = null
    private val oauthServer = OAuthLoopbackServer()
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    @Volatile
    private var pendingMicPermission: CompletableFuture<Boolean>? = null

    /** The notification's Stop button has stopped the engine: the page powers off too. */
    private val audioStopped: () -> Unit = {
        runOnUiThread {
            if (!isDestroyed) {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                webView?.evaluateJavascript("window.dispatchEvent(new Event('openaxe-audio-stopped'));", null)
            }
        }
    }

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
        AudioForegroundService.onStopped = audioStopped
        audioDevices = AndroidAudioDevices(this).also { it.start() }
        midiInput = AndroidMidiInput(this).also { it.start() }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView = WebView(this).also {
            root.addView(it, MATCH_PARENT, MATCH_PARENT)
            setUp(it)
            it.loadUrl("$ORIGIN/index.html")
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val data = intent.data ?: return
        if (data.scheme == "openaxe" && data.host == "oauth") {
            val code = data.getQueryParameter("code")
            val state = data.getQueryParameter("state")
            val error = data.getQueryParameter("error")
            if (code != null || error != null) {
                deliverOAuthCallback(code, state, error)
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_CHOOSER) {
            val callback = pendingFileCallback
            pendingFileCallback = null
            if (callback == null) return
            if (resultCode != RESULT_OK || data == null) {
                callback.onReceiveValue(null)
                return
            }
            val clip = data.clipData
            val uris = when {
                clip != null -> Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            callback.onReceiveValue(uris)
        }
    }

    private fun deliverOAuthCallback(code: String?, state: String?, error: String?) {
        val payload = JSONObject()
            .put("source", "openaxe-t3k-auth")
            .put("code", code ?: JSONObject.NULL)
            .put("state", state ?: JSONObject.NULL)
            .put("error", error ?: JSONObject.NULL)
            .toString()
        runOnUiThread {
            if (!isDestroyed) {
                webView?.evaluateJavascript(
                    "window.postMessage($payload, window.location.origin);",
                    null,
                )
            }
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_RECORD_AUDIO) {
            val granted = grantResults.getOrNull(permissions.indexOf(Manifest.permission.RECORD_AUDIO)) ==
                PackageManager.PERMISSION_GRANTED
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
                // Android 13 hides the notification with the Stop button unless it may show it.
                // In one request, as a second would be dropped while the first is open.
                val wanted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    arrayOf(Manifest.permission.RECORD_AUDIO)
                }
                requestPermissions(wanted, REQ_RECORD_AUDIO)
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
        view.webChromeClient = ChromeClient()

        // A message listener rather than addJavascriptInterface, which every frame
        // could call, including the YouTube and SoundCloud players in PLAYER.
        val ours = setOf(ORIGIN)
        WebViewCompat.addWebMessageListener(view, "openAxeNative", ours) { _, message, _, isMainFrame, reply ->
            val data = message.data
            if (isMainFrame && data != null) {
                NativeBridge.thread.execute {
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

    // Dismiss an open modal/dialog first; otherwise stay alive in the background
    // so closing the activity doesn't drop the page and unsaved edits (#563).
    @Deprecated("Deprecated in Java")
    @SuppressLint("GestureBackNavigation")
    override fun onBackPressed() {
        val view = webView
        if (view == null) {
            moveTaskToBack(true)
            return
        }
        view.evaluateJavascript(
            "(function(){var d=document.querySelector('[role=\"dialog\"],[aria-modal=\"true\"]');" +
                "if(!d)return false;" +
                "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true}));" +
                "return true;})()",
        ) { result ->
            if (result != "true") {
                moveTaskToBack(true)
            }
        }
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
            if (ok) {
                AudioForegroundService.start(applicationContext)
                runOnUiThread {
                    if (!isDestroyed) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        } else if (method == "openAxe.stop" || method == "openAxe.close") {
            AudioForegroundService.stop(applicationContext)
            runOnUiThread {
                if (!isDestroyed) window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
        return result
    }

    override fun onDestroy() {
        // Unless a newer activity has taken over already.
        if (AudioForegroundService.onStopped === audioStopped) AudioForegroundService.onStopped = null
        oauthServer.stop()
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        midiInput?.stop()
        midiInput = null
        audioDevices?.stop()
        audioDevices = null
        pendingMicPermission?.complete(false)
        pendingMicPermission = null
        // The engine outlives the activity; without a page nothing could stop it.
        if (isFinishing) {
            AudioForegroundService.stop(applicationContext)
            NativeBridge.thread.execute { NativeBridge.call("openAxe.stop", "[]".toByteArray()) }
        }
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private inner class ChromeClient : WebChromeClient() {
        // Storage Access Framework picker for .nam, IR .wav, tabs/GP, backing tracks, and presets (#563).
        override fun onShowFileChooser(
            webView: WebView?,
            filePathCallback: ValueCallback<Array<Uri>>?,
            fileChooserParams: FileChooserParams?,
        ): Boolean {
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = filePathCallback
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
            }
            return try {
                @Suppress("DEPRECATION")
                startActivityForResult(intent, REQ_FILE_CHOOSER)
                true
            } catch (_: ActivityNotFoundException) {
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = null
                false
            }
        }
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
            val url = request.url
            if (!request.isForMainFrame || (url.scheme == "https" && url.host == HOST)) return false
            if (url.scheme == "https" || url.scheme == "http") {
                // Start the RFC 8252 loopback bounce listener before launching Tone3000 OAuth (#563).
                val host = url.host?.lowercase()
                if (url.scheme == "https" &&
                    (host == "tone3000.com" || host?.endsWith(".tone3000.com") == true) &&
                    url.path?.contains("/oauth/authorize") == true
                ) {
                    oauthServer.start { code, state, error ->
                        deliverOAuthCallback(code, state, error)
                    }
                }
                openInBrowser(url)
            }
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
        const val REQ_FILE_CHOOSER = 1002
    }
}
