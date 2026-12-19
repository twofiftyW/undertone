package personal.undertone.player

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import org.json.JSONObject

// The remote challenge runs away from both privileged JavaScript interfaces.
// Its containing document uses the same local Tauri origin as the desktop app.
@SuppressLint("SetJavaScriptEnabled")
fun playbackCheck(activity: MainActivity, reply: (String) -> Unit) {
    val view = WebView(activity)
    view.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    view.settings.javaScriptEnabled = true
    view.settings.allowFileAccess = false
    view.settings.allowContentAccess = false
    view.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
            request.isForMainFrame || request.url.scheme != "https"
    }
    val dialog = AlertDialog.Builder(activity).setTitle("Monochrome")
        .setView(view).setNegativeButton(android.R.string.cancel, null).create()
    var result = JSONObject().put("error", "Monochrome could not verify playback. Please try again.")
    val deadline = android.os.SystemClock.elapsedRealtime() + 60000
    val poll = object : Runnable {
        override fun run() {
            if (!dialog.isShowing) return
            view.evaluateJavascript("window.checkResult || null") { value ->
                if (!dialog.isShowing) return@evaluateJavascript
                if (value != null && value.startsWith("{")) {
                    result = JSONObject(value)
                    dialog.dismiss()
                } else if (android.os.SystemClock.elapsedRealtime() >= deadline) dialog.dismiss()
                else view.postDelayed(this, 250)
            }
        }
    }
    dialog.setOnDismissListener {
        view.removeCallbacks(poll)
        view.destroy()
        reply(result.toString())
    }
    dialog.show()
    view.loadDataWithBaseURL("https://tauri.localhost/", """
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <body style="color:#aaa;text-align:center;font:14px sans-serif">
        <p id="label">Verifying playback…</p>
        <iframe width="300" height="90" frameborder="0" id="check"></iframe>
        <script>
        const frame = document.getElementById('check');
        addEventListener('message', e => {
          if (e.origin !== 'https://monochrome.st' || e.source !== frame.contentWindow ||
              e.data?.type !== 'monochrome-challenge') return;
          if (e.data.state === 'interactive') document.getElementById('label').hidden = true;
          if (e.data.state === 'done' && typeof e.data.token === 'string') window.checkResult = {data:e.data.token};
          if (e.data.state === 'error') window.checkResult = {error:'Monochrome verification failed.'};
        });
        frame.src='https://monochrome.st/challenge';
        </script>
    """.trimIndent(), "text/html", "UTF-8", null)
    view.post(poll)
}
