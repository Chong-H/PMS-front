package com.pc.pmsdev

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.hardware.fingerprint.FingerprintManager
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin
class StartupAuthPlugin(private val activity: Activity) : Plugin(activity) {
    private var pending: Invoke? = null
    private var fingerprintSignal: CancellationSignal? = null
    private var fingerprintDialog: AlertDialog? = null
    private var pendingExport: Invoke? = null
    private val userSecurity = UserSecurity(activity)

    @Command
    fun securityCapabilities(invoke: Invoke) = userSecurity.capabilities(invoke)

    @Command
    fun openBiometricEnrollment(invoke: Invoke) = userSecurity.enroll(invoke)

    @Command
    fun protectUnlockSecret(invoke: Invoke) = userSecurity.protect(invoke) { pending != null || pendingExport != null }

    @Command
    fun unprotectUnlockSecret(invoke: Invoke) = userSecurity.unprotect(invoke) { pending != null || pendingExport != null }

    @Command
    fun removeUnlockSecret(invoke: Invoke) = userSecurity.remove(invoke)

    @Command
    fun cancelDeviceVerification(invoke: Invoke) {
        activity.runOnUiThread {
            pending?.let { complete(it, "cancelled") }
            userSecurity.destroy()
            invoke.resolve()
        }
    }

    // BiometricPrompt selects the system's biometric modality. FingerprintManager is
    // retained here to request only the enrolled fingerprint, without a PIN/face fallback.
    @Suppress("DEPRECATION")
    @Command
    fun availability(invoke: Invoke) {
        val status = try {
            val manager = activity.getSystemService(FingerprintManager::class.java)
            when {
                manager == null || !manager.isHardwareDetected -> "unconfigured"
                !manager.hasEnrolledFingerprints() -> "unconfigured"
                else -> "available"
            }
        } catch (_: RuntimeException) { "unavailable" }
        invoke.resolveObject(status)
    }

    @Suppress("DEPRECATION")
    @Command
    fun authenticate(invoke: Invoke) {
        val english = invoke.getArgs().optString("language") == "en"
        activity.runOnUiThread {
            if (pending != null || pendingExport != null || userSecurity.isAuthenticating || !(activity as MainActivity).canPromptForUnlock) {
                invoke.resolveObject("unavailable")
                return@runOnUiThread
            }
            pending = invoke
            try {
                val manager = activity.getSystemService(FingerprintManager::class.java)
                if (manager == null || !manager.isHardwareDetected || !manager.hasEnrolledFingerprints()) {
                    complete(invoke, "unavailable")
                    return@runOnUiThread
                }
                val signal = CancellationSignal()
                fingerprintSignal = signal
                fingerprintDialog = AlertDialog.Builder(activity)
                    .setTitle(if (english) "Unlock PassEPEE" else "解锁 PassEPEE")
                    .setMessage(if (english) "Touch your device fingerprint sensor." else "请将手指放在设备的指纹传感器上。")
                    .setNegativeButton(if (english) "Cancel" else "取消") { _, _ -> complete(invoke, "cancelled") }
                    .setOnCancelListener { complete(invoke, "cancelled") }
                    .create().also {
                        it.setCanceledOnTouchOutside(false)
                        it.show()
                    }
                manager.authenticate(null, signal, 0, object : FingerprintManager.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: FingerprintManager.AuthenticationResult) {
                        complete(invoke, "verified")
                    }

                    override fun onAuthenticationFailed() {
                        if (pending === invoke) fingerprintDialog?.setMessage(
                            if (english) "Fingerprint not recognized. Try again." else "指纹未匹配，请重试。")
                    }

                    override fun onAuthenticationHelp(helpMsgId: Int, helpString: CharSequence) {
                        if (pending === invoke) fingerprintDialog?.setMessage(helpString)
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        if (pending !== invoke) return
                        complete(invoke, if (errorCode == FingerprintManager.FINGERPRINT_ERROR_CANCELED)
                            "cancelled" else "unavailable")
                    }
                }, Handler(Looper.getMainLooper()))
            } catch (_: RuntimeException) {
                complete(invoke, "unavailable")
            }
        }
    }

    private fun complete(invoke: Invoke, result: String) {
        if (pending !== invoke) return
        pending = null
        val signal = fingerprintSignal
        val dialog = fingerprintDialog
        fingerprintSignal = null
        fingerprintDialog = null
        signal?.cancel()
        dialog?.dismiss()
        invoke.resolveObject(result)
    }

    override fun onPause() {
        // FingerprintManager has no system dialog lifecycle to cancel for us.
        pending?.let { complete(it, "cancelled") }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        pending?.let { complete(it, "cancelled") }
        pendingExport?.let { finishExport(it, false) }
        userSecurity.destroy()
    }

    // Use Android's Storage Access Framework rather than unsupported WebView blob downloads.
    @Command
    fun exportBackup(invoke: Invoke) {
        activity.runOnUiThread {
            if (pendingExport != null || userSecurity.isAuthenticating || !(activity as MainActivity).canPromptForUnlock) {
                invoke.reject("A backup cannot be saved right now")
                return@runOnUiThread
            }
            pendingExport = invoke
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/json"
                    putExtra(Intent.EXTRA_TITLE, invoke.getArgs().getString("fileName"))
                }
                startActivityForResult(invoke, intent, "backupLocationResult")
            } catch (_: Exception) {
                finishExport(invoke, false, "Could not open the backup save dialog")
            }
        }
    }

    @ActivityCallback
    fun backupLocationResult(invoke: Invoke, result: ActivityResult) {
        if (pendingExport !== invoke) return
        if (result.resultCode != Activity.RESULT_OK) {
            finishExport(invoke, false)
            return
        }
        val uri = result.data?.data
        if (uri == null) {
            finishExport(invoke, false, "No backup file location was returned")
            return
        }
        // Document providers may be slow; keep the UI responsive while writing encrypted bytes.
        Thread({
            try {
                val contents = invoke.getArgs().getString("contents")
                val output = activity.contentResolver.openOutputStream(uri, "wt")
                    ?: throw java.io.IOException("No output stream")
                output.use {
                    it.write(contents.toByteArray(Charsets.UTF_8))
                    it.flush()
                }
                activity.runOnUiThread { finishExport(invoke, true) }
            } catch (_: Exception) {
                activity.runOnUiThread {
                    finishExport(invoke, false, "Could not write the encrypted backup file")
                }
            }
        }, "passepee-backup-export").start()
    }

    private fun finishExport(invoke: Invoke, saved: Boolean, error: String? = null) {
        if (pendingExport !== invoke) return
        pendingExport = null
        if (error == null) invoke.resolveObject(saved) else invoke.reject(error)
    }

    @Command
    fun finishLocked(invoke: Invoke) {
        activity.runOnUiThread {
            invoke.resolve()
            (activity as MainActivity).leaveTask()
        }
    }

    @Command
    fun launchPageLoaded(invoke: Invoke) {
        val number = invoke.getArgs().getLong("number")
        activity.runOnUiThread {
            (activity as MainActivity).onLaunchPageLoaded(number)
            invoke.resolve()
        }
    }
}
