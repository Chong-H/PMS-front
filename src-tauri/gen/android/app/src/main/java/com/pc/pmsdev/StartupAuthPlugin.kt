package com.pc.pmsdev

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin
class StartupAuthPlugin(private val activity: Activity) : Plugin(activity) {
    private var pending: Invoke? = null

    @Command
    fun availability(invoke: Invoke) {
        val manager = BiometricManager.from(activity)
        val status = when (manager.canAuthenticate(BIOMETRIC_STRONG)) {
            BiometricManager.BIOMETRIC_SUCCESS -> "available"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "unconfigured"
            // Android 10 cannot classify some enrolled sensors; a system PIN can still verify.
            BiometricManager.BIOMETRIC_STATUS_UNKNOWN ->
                if (manager.canAuthenticate(BIOMETRIC_WEAK) == BiometricManager.BIOMETRIC_SUCCESS)
                    "available" else "unavailable"
            else -> "unavailable"
        }
        invoke.resolveObject(status)
    }

    @Command
    fun authenticate(invoke: Invoke) {
        val english = invoke.getArgs().optString("language") == "en"
        val title = if (english) "Unlock PassEPEE" else "解锁 PassEPEE"
        activity.runOnUiThread {
            if (pending != null || !(activity as MainActivity).canPromptForUnlock) {
                invoke.resolveObject("unavailable")
                return@runOnUiThread
            }
            pending = invoke
            try {
                val legacyFallback = Build.VERSION.SDK_INT < Build.VERSION_CODES.R
                if (legacyFallback && BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)
                    != BiometricManager.BIOMETRIC_SUCCESS) {
                    confirmDeviceCredential(invoke, title)
                    return@runOnUiThread
                }
                val info = BiometricPrompt.PromptInfo.Builder().setTitle(title)
                if (legacyFallback) {
                    info.setAllowedAuthenticators(BIOMETRIC_STRONG)
                        .setNegativeButtonText(if (english) "Use screen lock" else "使用锁屏凭据")
                } else {
                    info.setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
                }
                val callback = object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        complete(invoke, "verified")
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        if (pending !== invoke) return
                        when (errorCode) {
                            BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                            BiometricPrompt.ERROR_LOCKOUT,
                            BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> {
                                if (legacyFallback) confirmDeviceCredential(invoke, title)
                                else complete(invoke, "unavailable")
                            }
                            BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_CANCELED ->
                                complete(invoke, "cancelled")
                            else -> complete(invoke, "unavailable")
                        }
                    }
                }
                BiometricPrompt(activity as AppCompatActivity, ContextCompat.getMainExecutor(activity), callback)
                    .authenticate(info.build())
            } catch (_: RuntimeException) {
                complete(invoke, "unavailable")
            }
        }
    }

    // Android 10 and earlier require a separate system intent for a strong biometric's PIN fallback.
    @Suppress("DEPRECATION")
    private fun confirmDeviceCredential(invoke: Invoke, title: String) {
        try {
            val keyguard = activity.getSystemService(KeyguardManager::class.java)
            val intent = keyguard?.createConfirmDeviceCredentialIntent(title, null)
            if (intent == null) complete(invoke, "unavailable")
            else startActivityForResult(invoke, intent, "credentialResult")
        } catch (_: RuntimeException) {
            complete(invoke, "unavailable")
        }
    }

    @ActivityCallback
    fun credentialResult(invoke: Invoke, result: ActivityResult) {
        complete(invoke, if (result.resultCode == Activity.RESULT_OK) "verified" else "cancelled")
    }

    private fun complete(invoke: Invoke, result: String) {
        if (pending !== invoke) return
        pending = null
        invoke.resolveObject(result)
    }

    override fun onDestroy(activity: AppCompatActivity) {
        pending?.let { complete(it, "cancelled") }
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
