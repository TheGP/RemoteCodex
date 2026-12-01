package com.thegp.remotecodex

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.Executors

private const val assetHost = "appassets.androidplatform.net"
private const val assetOrigin = "https://" + assetHost
private const val appPage = assetOrigin + "/assets/index.html"

class MainActivity : Activity() {
    private lateinit var web: WebView
    private val worker = Executors.newSingleThreadExecutor()
    private val profileStore by lazy { getSharedPreferences("server-profile", MODE_PRIVATE) }
    private val pairingKey by lazy { PairingKey(this) }
    private var transport: SshTransport? = null
    private var pairing = false
    @Volatile private var foreground = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            setContentView(TextView(this).apply { text = "Update Android System WebView to open Remote Codex." })
            return
        }
        web = WebView(this)
        val root = FrameLayout(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener { view, insets ->
                val padding = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom)
                insets
            }
        }
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
        }
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                loader.shouldInterceptRequest(request.url)
                    ?: WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = request.url.toString() != appPage
        }
        WebViewCompat.addWebMessageListener(web, "remoteAndroid", setOf(assetOrigin)) { _, message, sourceOrigin, mainFrame, reply ->
            if (mainFrame && sourceOrigin.scheme == "https" && sourceOrigin.host == assetHost && sourceOrigin.port in listOf(-1, 443)) {
                val value = message.data
                if (value != null && value.length <= maxRequestBytes) onMessage(value, reply)
            }
        }
        WebViewCompat.addDocumentStartJavaScript(web, "window.remoteCodexMobile = true;", setOf(assetOrigin))
        web.loadUrl(appPage)
        if (loadProfile() == null) showPairing()
    }

    private fun loadProfile(): Profile? {
        val host = profileStore.getString("host", null) ?: return null
        return Profile(host, profileStore.getString("user", "")!!, profileStore.getInt("port", 22),
            profileStore.getString("fingerprint", "")!!)
    }

    private fun onMessage(value: String, reply: JavaScriptReplyProxy) {
        val request = try { JSONObject(value) } catch (_: Exception) { return }
        val id = request.optLong("id", 0)
        if (id <= 0) return
        val data = request.optJSONObject("params") ?: JSONObject()
        when (request.optString("method")) {
            "app/settings" -> answer(reply, id, JSONObject().put("configured", loadProfile() != null))
            "app/pair" -> { showPairing(); answer(reply, id, JSONObject.NULL) }
            "app/copy" -> {
                getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Remote Codex", data.optString("text")))
                answer(reply, id, JSONObject.NULL)
            }
            "app/openLink" -> {
                val target = Uri.parse(data.optString("href"))
                if (target.scheme !in listOf("http", "https") || target.host.isNullOrBlank()) {
                    answer(reply, id, error = "Open this workspace file on the connected desktop.")
                    return
                }
                try { startActivity(Intent(Intent.ACTION_VIEW, target)); answer(reply, id, JSONObject.NULL) }
                catch (_: Exception) { answer(reply, id, error = "Could not open the link.") }
            }
            "app/connect" -> {
                val options = loadProfile()
                if (options == null) { answer(reply, id, false); return }
                worker.execute {
                    var next: SshTransport? = null
                    try {
                        check(foreground) { "Open the app to connect." }
                        transport?.close()
                        next = SshTransport(options, pairingKey)
                        val session = next
                        transport = session
                        session.open({ line ->
                            if (!worker.isShutdown) worker.execute { if (transport === session) post(reply, line) }
                        }, {
                            if (!worker.isShutdown) worker.execute { if (transport === session) disconnect(reply) }
                        })
                        answer(reply, id, true)
                    } catch (failure: Exception) {
                        next?.close()
                        transport = null
                        answer(reply, id, error = failure.message ?: "Could not connect to the SSH server.")
                    }
                }
            }
            else -> worker.execute {
                try {
                    val session = transport ?: error("Connect to the shared server first.")
                    session.send(value)
                } catch (failure: IOException) {
                    answer(reply, id, error = failure.message ?: "SSH write interrupted.", deliveryUnknown = true)
                } catch (failure: Exception) { answer(reply, id, error = failure.message ?: "Could not send the request.") }
            }
        }
    }

    private fun answer(reply: JavaScriptReplyProxy, id: Long, result: Any = JSONObject.NULL, error: String? = null, deliveryUnknown: Boolean = false) {
        val message = JSONObject().put("id", id)
        if (error == null) message.put("result", result) else message.put("error", error)
        if (deliveryUnknown) message.put("deliveryUnknown", true)
        post(reply, message.toString())
    }

    private fun post(reply: JavaScriptReplyProxy, text: String) {
        runOnUiThread { if (!isDestroyed) reply.postMessage(text) }
    }

    private fun disconnect(reply: JavaScriptReplyProxy) {
        val previous = transport
        transport = null
        previous?.close()
        post(reply, """{"notification":{"method":"connection/closed","params":{"message":"Disconnected from the shared server."}}}""")
    }

    override fun onStart() {
        super.onStart()
        foreground = true
    }

    override fun onResume() {
        super.onResume()
        if (::web.isInitialized) {
            web.onResume()
            web.evaluateJavascript("window.resumeRemoteAndroid?.()", null)
        }
    }

    override fun onStop() {
        foreground = false
        if (::web.isInitialized) {
            web.evaluateJavascript("window.pauseRemoteAndroid?.()", null)
            web.onPause()
        }
        worker.execute { val previous = transport; transport = null; previous?.close() }
        super.onStop()
    }

    override fun onDestroy() {
        if (::web.isInitialized) web.destroy()
        worker.shutdown()
        super.onDestroy()
    }

    private fun showPairing() {
        if (pairing) return
        pairing = true
        val profile = loadProfile()
        val fields = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, 0)
        }
        fun field(label: String, value: String, type: Int): EditText {
            fields.addView(TextView(this).apply { text = label })
            return EditText(this).apply {
                setSingleLine()
                inputType = type
                contentDescription = label
                setText(value)
                fields.addView(this, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
        }
        val text = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        val host = field("Server host or IP", profile?.host.orEmpty(), text)
        val user = field("SSH username", profile?.user.orEmpty(), text)
        val port = field("SSH port", (profile?.port ?: 22).toString(), InputType.TYPE_CLASS_NUMBER)
        val fingerprint = field("Trusted server SHA256 fingerprint", profile?.fingerprint.orEmpty(), text)
        fields.addView(TextView(this).apply { this.text = "Add this phone’s public key to the server using the companion’s restricted SSH command." })
        val dialog = AlertDialog.Builder(this).setTitle("Shared Codex server")
            .setView(ScrollView(this).apply { addView(fields) })
            .setNegativeButton("Cancel", null).setNeutralButton("Copy public key", null).setPositiveButton("Connect", null).create()
        dialog.setOnDismissListener { pairing = false }
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener {
            worker.execute {
                val key = runCatching { pairingKey.publicKey() }
                runOnUiThread {
                    key.onSuccess {
                        getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("SSH public key", it))
                    }.onFailure { fingerprint.error = "Could not generate the phone's SSH key." }
                }
            }
        }
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val next = Profile(host.text.toString().trim(), user.text.toString().trim(),
                port.text.toString().toIntOrNull() ?: 0, fingerprint.text.toString().trim())
            try { next.validate() } catch (error: Exception) { fingerprint.error = error.message; return@setOnClickListener }
            profileStore.edit().putString("host", next.host).putString("user", next.user).putInt("port", next.port)
                .putString("fingerprint", next.fingerprint).apply()
            worker.execute { val previous = transport; transport = null; previous?.close() }
            dialog.dismiss()
            web.reload()
        }
    }
}
