package personal.undertone.player

import android.app.Activity
import android.app.AlertDialog
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import org.json.JSONTokener

private fun geniusOrigin(uri: Uri) = uri.scheme == "https" && uri.encodedAuthority == "genius.com"

// This browser is separate from the local player. Never expose the device or
// audio interfaces to a remote page, including during human verification.
internal fun geniusReader(activity: Activity, url: String, reply: (String) -> Unit) {
    val uri = Uri.parse(url)
    if (!geniusOrigin(uri) || !(uri.path == "/search" || uri.path?.endsWith("-lyrics") == true)
        || activity.isFinishing || activity.isDestroyed) {
        reply("""{"error":"Could not open Genius"}""")
        return
    }
    val script = activity.assets.open("genius-reader.js").bufferedReader().use { it.readText() }
    val browser = WebView(activity)
    browser.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        allowContentAccess = false
    }
    browser.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest) =
            request.isForMainFrame && !geniusOrigin(request.url)
    }
    val dialog = AlertDialog.Builder(activity).setTitle("Genius").setView(browser)
        .setNegativeButton(android.R.string.cancel, null).create()
    var result: String? = null
    val read = object : Runnable {
        override fun run() {
            if (!dialog.isShowing || activity.isDestroyed) return
            browser.evaluateJavascript(script) { json ->
                if (!dialog.isShowing) return@evaluateJavascript
                val text = runCatching { JSONTokener(json).nextValue() as? String }.getOrNull()
                if (!text.isNullOrBlank() && text.length <= 48000) {
                    result = text
                    dialog.dismiss()
                } else browser.postDelayed(this, 1000)
            }
        }
    }
    val timeout = Runnable { if (dialog.isShowing) dialog.dismiss() }
    dialog.setOnDismissListener {
        browser.removeCallbacks(read)
        browser.removeCallbacks(timeout)
        browser.stopLoading()
        browser.destroy()
        reply(JSONObject().put("data", result ?: JSONObject.NULL).toString())
    }
    dialog.show()
    browser.loadUrl(url)
    browser.postDelayed(read, 1000)
    browser.postDelayed(timeout, 180000)
}
