package personal.undertone.player

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

// Keep the remote challenge away from both privileged JavaScript interfaces.
@SuppressLint("SetJavaScriptEnabled")
fun playbackCheck(activity: MainActivity, reply: (String) -> Unit) {
    val view = WebView(activity)
    view.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    view.settings.javaScriptEnabled = true
    view.settings.domStorageEnabled = true
    view.settings.allowFileAccess = false
    view.settings.allowContentAccess = false
    val label = TextView(activity).apply { gravity = android.view.Gravity.CENTER }
    val density = activity.resources.displayMetrics.density
    val content = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(label, -1, (52 * density).toInt())
        addView(view, -1, (112 * density).toInt())
    }
    val dialog = AlertDialog.Builder(activity).setTitle("Monochrome").setView(content)
        .setPositiveButton("Retry", null).setNegativeButton(android.R.string.cancel, null).create()
    dialog.setCanceledOnTouchOutside(false)
    var result = JSONObject().put("error", "Playback verification cancelled.")
    var attempt = 0
    val slow = Runnable { label.text = "Still waiting for verification. You can retry." }
    fun failed() {
        view.removeCallbacks(slow)
        label.text = "Verification didn’t load. Check your connection and retry."
    }
    view.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
            request.isForMainFrame || request.url.scheme != "https"

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
            if (request.isForMainFrame || request.url.toString() == "https://monochrome.st/challenge") failed()
        }
    }
    val poll = object : Runnable {
        override fun run() {
            if (!dialog.isShowing) return
            val generation = attempt
            view.evaluateJavascript("window.checkResult || null") { value ->
                if (!dialog.isShowing || generation != attempt) return@evaluateJavascript
                val state = value?.takeIf { it.startsWith("{") }?.let { JSONObject(it) }
                if (state?.optInt("attempt") == generation) {
                    when (state.optString("state")) {
                        "done" -> if (state.optString("token").isNotBlank()) {
                            result = JSONObject().put("data", state.getString("token"))
                            dialog.dismiss()
                            return@evaluateJavascript
                        }
                        "interactive" -> {
                            view.removeCallbacks(slow)
                            label.text = "Complete the verification below."
                        }
                        "error" -> failed()
                    }
                }
                view.postDelayed(this, 180)
            }
        }
    }
    fun start() {
        attempt++
        view.removeCallbacks(slow)
        view.removeCallbacks(poll)
        label.text = "Loading verification…"
        view.loadDataWithBaseURL("https://tauri.localhost/", """
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <body style="margin:0;text-align:center">
            <iframe width="300" height="106" style="border:none;max-width:100%" id="check"></iframe>
            <script>
            const frame = document.getElementById('check');
            addEventListener('message', e => {
              if (e.origin !== 'https://monochrome.st' || e.source !== frame.contentWindow ||
                  e.data?.type !== 'monochrome-challenge') return;
              const {state, token} = e.data;
              if (state === 'done' && typeof token === 'string' && token.trim())
                window.checkResult = {attempt:$attempt, state, token};
              else if (state === 'interactive' || state === 'error') window.checkResult = {attempt:$attempt, state};
            });
            frame.src='https://monochrome.st/challenge';
            </script>
        """.trimIndent(), "text/html", "UTF-8", null)
        view.postDelayed(slow, 15000)
        view.post(poll)
    }
    dialog.setOnDismissListener {
        view.removeCallbacks(slow)
        view.removeCallbacks(poll)
        content.removeView(view)
        view.destroy()
        reply(result.toString())
    }
    dialog.show()
    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { start() }
    start()
}
