package com.pc.pmsdev

import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.Lifecycle

class MainActivity : TauriActivity() {
  private companion object {
    val handleBackScript = """
      (function () {
        try {
          if (typeof window.pmsHandleAndroidBack === 'function') {
            return window.pmsHandleAndroidBack();
          }
        } catch (error) {
          console.error('Unable to handle Android Back in the app', error);
        }
        var route = window.location.hash.split('?')[0];
        if (route === '' || route === '#/' || route === '#') return false;
        window.location.replace('#/');
        return true;
      })()
    """.trimIndent()
  }

  private var appWebView: WebView? = null
  private var entryUri: Uri? = null
  private var parked = false
  private var launchNumber = 0L
  private var backRequest: Any? = null
  internal val canPromptForUnlock: Boolean
    get() = !parked && !isFinishing && !isDestroyed &&
      lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

  private val appBackCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      if (backRequest != null || parked || isFinishing || isDestroyed) return

      val webView = appWebView
      if (webView == null || webView.visibility != View.VISIBLE) {
        leaveTask()
        return
      }

      val request = Any()
      backRequest = request
      try {
        webView.evaluateJavascript(handleBackScript) { handled ->
          if (backRequest !== request) return@evaluateJavascript
          backRequest = null
          if (handled != "true") leaveTask()
        }
      } catch (_: IllegalStateException) {
        backRequest = null
        leaveTask()
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    installBackCallback()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    installBackCallback()
  }

  private fun launchEntry(view: WebView): Uri? {
    entryUri?.let { return it }
    val uri = view.url?.let(Uri::parse) ?: return null
    if (uri.scheme != "https" && uri.scheme != "http") return null
    // Vue's hash router expects a literal "#/"; fragment("/") would produce "#%2F".
    return uri.buildUpon().encodedFragment("/").build().also { entryUri = it }
  }

  // Finishing the last Tauri window tears down the native event loop. Keep the
  // Activity, but discard the vault document so Back still ends this session.
  internal fun leaveTask() {
    if (parked || isFinishing || isDestroyed) return
    backRequest = null
    parked = true
    launchNumber++
    val view = appWebView
    if (view != null && launchEntry(view) != null) {
      view.visibility = View.INVISIBLE
      view.loadUrl("about:blank")
    }
    if (!moveTaskToBack(true)) reopenTask()
  }

  override fun onPause() {
    backRequest = null
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    reopenTask()
  }

  private fun reopenTask() {
    if (!parked) return
    parked = false
    val view = appWebView ?: return
    // The first document may have arrived after Back, while the task was parked.
    val entry = launchEntry(view) ?: return
    val url = entry.buildUpon().appendQueryParameter("pmsLaunch", launchNumber.toString()).build()
    view.visibility = View.INVISIBLE
    view.loadUrl(url.toString())
  }

  internal fun onLaunchPageLoaded(number: Long) {
    val view = appWebView ?: return
    if (number != launchNumber || parked || view.visibility == View.VISIBLE) return
    // Reveal only when the new document can be drawn, including on a rapid reopen.
    view.postVisualStateCallback(number, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        if (requestId == launchNumber && !parked && !isDestroyed) {
          view.visibility = View.VISIBLE
          view.clearHistory()
        }
      }
    })
  }

  private fun installBackCallback() {
    // Install after the Tauri WebView is attached so this handles Back before its history callback.
    appBackCallback.remove()
    onBackPressedDispatcher.addCallback(this, appBackCallback)
  }
}
