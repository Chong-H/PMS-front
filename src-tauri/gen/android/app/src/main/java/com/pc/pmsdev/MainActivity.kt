package com.pc.pmsdev

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge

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
  private var isHandlingBack = false
  private val appBackCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      if (isHandlingBack || isFinishing || isDestroyed) return

      val webView = appWebView
      if (webView == null) {
        finish()
        return
      }

      isHandlingBack = true
      try {
        webView.evaluateJavascript(handleBackScript) { handled ->
          isHandlingBack = false
          if (handled != "true" && !isFinishing && !isDestroyed) finish()
        }
      } catch (_: IllegalStateException) {
        isHandlingBack = false
        if (!isFinishing && !isDestroyed) finish()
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

  private fun installBackCallback() {
    // Install after the Tauri WebView is attached so this handles Back before its history callback.
    appBackCallback.remove()
    onBackPressedDispatcher.addCallback(this, appBackCallback)
  }
}
