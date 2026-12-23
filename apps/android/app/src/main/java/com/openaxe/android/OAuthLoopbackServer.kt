package com.openaxe.android

import android.net.Uri
import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.util.concurrent.Executors

/**
 * Short-lived RFC 8252 loopback HTTP listener on 127.0.0.1:54010 for Tone3000
 * OAuth (issue #563). Reuses the pre-registered desktop loopback redirect URI,
 * delivers code/state/error straight to the WebView without reloading it, and
 * bounces the browser back to OpenAxe via the `openaxe://oauth/callback` scheme.
 */
class OAuthLoopbackServer {
    private val executor = Executors.newSingleThreadExecutor { Thread(it, "openaxe-oauth") }

    @Volatile
    private var serverSocket: ServerSocket? = null

    fun start(onCallback: (code: String?, state: String?, error: String?) -> Unit) {
        stop()
        executor.execute {
            val socket = try {
                ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT), 4)
                    soTimeout = TIMEOUT_MS
                }
            } catch (_: Exception) {
                return@execute
            }
            serverSocket = socket

            try {
                while (!socket.isClosed) {
                    val client = try {
                        socket.accept()
                    } catch (_: SocketTimeoutException) {
                        break
                    } catch (_: Exception) {
                        break
                    }

                    // Any app or browser tab can connect here, and a browser may open a
                    // connection and drop it. Only the callback itself ends the wait.
                    var handled = false
                    try {
                        client.use { conn ->
                            conn.soTimeout = 5_000
                            val reader = BufferedReader(InputStreamReader(conn.getInputStream()))
                            val requestLine = reader.readLine() ?: return@use
                            val parts = requestLine.split(" ")
                            val rawPath = parts.getOrNull(1) ?: "/"

                            val uri = Uri.parse("http://127.0.0.1$rawPath")
                            if (uri.path != "/callback") {
                                val notFound = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                conn.getOutputStream().write(notFound.toByteArray(Charsets.UTF_8))
                                conn.getOutputStream().flush()
                                return@use
                            }

                            val code = uri.getQueryParameter("code")
                            val state = uri.getQueryParameter("state")
                            val error = uri.getQueryParameter("error")

                            handled = true
                            onCallback(code, state, error)

                            val html = """
                                <!doctype html>
                                <html><head><meta charset="utf-8"><title>OpenAxe</title></head>
                                <body style="font-family:sans-serif;background:#111;color:#eee;padding:2rem;text-align:center;">
                                <h2>Returning to OpenAxe</h2>
                                <p><a href="$RETURN_SCHEME" style="color:#f59e0b;">Tap here if OpenAxe did not open automatically</a></p>
                                </body></html>
                            """.trimIndent().toByteArray(Charsets.UTF_8)

                            val headers = buildString {
                                append("HTTP/1.1 302 Found\r\n")
                                append("Location: $RETURN_SCHEME\r\n")
                                append("Content-Type: text/html; charset=utf-8\r\n")
                                append("Content-Length: ${html.size}\r\n")
                                append("Connection: close\r\n\r\n")
                            }
                            conn.getOutputStream().write(headers.toByteArray(Charsets.UTF_8))
                            conn.getOutputStream().write(html)
                            conn.getOutputStream().flush()
                        }
                    } catch (e: Exception) {
                        Log.w("OpenAxe", "sign-in connection failed", e)
                    }
                    if (handled) break
                }
            } finally {
                try {
                    socket.close()
                } catch (_: Exception) {
                }
                if (serverSocket === socket) serverSocket = null
            }
        }
    }

    fun stop() {
        val current = serverSocket
        serverSocket = null
        try {
            current?.close()
        } catch (_: Exception) {
        }
    }

    companion object {
        const val PORT = 54010
        const val RETURN_SCHEME = "openaxe://oauth/callback"
        private const val TIMEOUT_MS = 5 * 60 * 1000
    }
}
