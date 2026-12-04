package com.pc.pmsdev

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.hardware.fingerprint.FingerprintManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import app.tauri.plugin.Invoke
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Only opaque, authenticated ciphertext leaves AndroidKeyStore-backed secret protection. */
internal class UserSecurity(private val activity: Activity) {
    private companion object {
        const val PROTECTION = "android-keystore-auth-per-use"
        const val FINGERPRINT_PROTECTION = "android-keystore-fingerprint"
        const val VAULT_ID = "user-security"
        val uuidPattern = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    }

    private class SecurityFailure(val code: String, message: String) : Exception(message)

    private data class Record(
        val profileId: String,
        val vaultId: String,
        val bindingId: String,
        val alias: String,
        val iv: ByteArray,
        val ciphertext: ByteArray,
        val method: String? = null,
    )

    private class Request(
        val invoke: Invoke,
        val profileId: String,
        val vaultId: String,
        val bindingId: String,
        val alias: String,
        val cipher: Cipher,
        val plaintext: ByteArray?,
        val previousAlias: String?,
        val ciphertext: ByteArray?,
        val method: String?,
    ) {
        val protecting get() = plaintext != null
        var prompt: BiometricPrompt? = null
        var fingerprintSignal: CancellationSignal? = null
        var fingerprintDialog: AlertDialog? = null
    }

    private var pending: Request? = null
    val isAuthenticating get() = pending != null

    private fun state(): String = when (BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)) {
        BiometricManager.BIOMETRIC_SUCCESS -> "available"
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "not_enrolled"
        BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "no_hardware"
        else -> "unavailable"
    }

    @Suppress("DEPRECATION")
    private fun fingerprintState(): String = try {
        val manager = activity.getSystemService(FingerprintManager::class.java)
        when {
            manager == null || !manager.isHardwareDetected -> "no_hardware"
            !manager.hasEnrolledFingerprints() -> "not_enrolled"
            else -> "available"
        }
    } catch (_: Exception) { "unavailable" }

    private fun methodCapability(state: String, reason: String, canEnroll: Boolean = false) = mapOf(
        "state" to state, "canAuthenticate" to (state == "available"), "canEnroll" to canEnroll, "reason" to reason,
    )

    private fun requestedMethod(invoke: Invoke): String? {
        val args = invoke.getArgs()
        if (!args.has("method") || args.isNull("method")) return null
        val method = args.getString("method")
        if (method !in listOf("face", "fingerprint", "windows", "hello")) throw SecurityFailure("invalid_method", "Invalid device verification method")
        return method
    }

    private fun protection(method: String?) = if (method == "fingerprint") FINGERPRINT_PROTECTION else PROTECTION

    fun capabilities(invoke: Invoke) {
        try {
            invoke.resolveObject(mapOf(
                "platform" to "android",
                "methods" to mapOf(
                    "face" to methodCapability(
                        if (activity.packageManager.hasSystemFeature("android.hardware.biometrics.face")) "unsupported" else "no_hardware",
                        if (activity.packageManager.hasSystemFeature("android.hardware.biometrics.face")) "independent_face_api_unavailable" else "face_hardware_missing"),
                    "fingerprint" to fingerprintState().let { status -> methodCapability(status, when (status) {
                        "available" -> ""
                        "no_hardware" -> "fingerprint_hardware_missing"
                        "not_enrolled" -> "fingerprint_not_enrolled"
                        else -> "fingerprint_unavailable"
                    }, status == "available" || status == "not_enrolled") },
                    "windows" to methodCapability("unsupported", "platform_unsupported"),
                    "hello" to methodCapability("unsupported", "platform_unsupported"),
                ),
                "biometric" to mapOf(
                    "state" to state(), "policy" to "system-strong", "canSelectModality" to false,
                    "protection" to PROTECTION,
                ),
            ))
        } catch (error: Exception) { reject(invoke, error) }
    }

    fun enroll(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val preferred = invoke.getArgs().getString("preferred")
                if (preferred !in listOf("face", "fingerprint", "system", "hello")) {
                    throw SecurityFailure("invalid_method", "Invalid system enrollment method")
                }
                if (preferred != "fingerprint") throw SecurityFailure("unsupported", "This app can only independently enroll and verify fingerprints on Android")
                if (fingerprintState() !in listOf("available", "not_enrolled")) throw SecurityFailure("no_hardware", "No usable fingerprint reader was detected")
                val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    @Suppress("DEPRECATION")
                    Intent(Settings.ACTION_FINGERPRINT_ENROLL)
                } else {
                    Intent(Settings.ACTION_SECURITY_SETTINGS)
                }
                try { activity.startActivity(intent) }
                catch (_: RuntimeException) { activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }
                invoke.resolve()
            } catch (error: Exception) { reject(invoke, error) }
        }
    }

    private fun scope(invoke: Invoke): Pair<String, String> {
        val args = invoke.getArgs()
        val profileId = args.getString("profileId")
        val vaultId = args.getString("vaultId")
        if (!uuidPattern.matches(profileId) || vaultId != VAULT_ID) {
            throw SecurityFailure("invalid_scope", "Invalid user security profile")
        }
        return Pair(profileId, vaultId)
    }

    private fun aliasPrefix(profileId: String, method: String?) = "PassEPEE.user-security.$profileId." + (method?.let { "$it." } ?: "")
    private fun file(profileId: String, method: String?) = AtomicFile(File(File(activity.noBackupFilesDir, "user-security"), profileId + (method?.let { ".$it" } ?: "") + ".json"))
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun decode(value: String, expectedLength: Int? = null): ByteArray {
        val bytes = try { Base64.decode(value, Base64.NO_WRAP) }
        catch (_: IllegalArgumentException) { throw SecurityFailure("damaged_record", "Invalid protected key encoding") }
        if ((expectedLength != null && bytes.size != expectedLength)
            || Base64.encodeToString(bytes, Base64.NO_WRAP) != value) {
            bytes.fill(0)
            throw SecurityFailure("damaged_record", "Invalid protected key encoding")
        }
        return bytes
    }

    private fun aad(profileId: String, vaultId: String, bindingId: String, method: String?) =
        ("PassEPEE.user-security.v1\u0000$profileId\u0000$vaultId\u0000$bindingId" + (method?.let { "\u0000$it" } ?: "")).toByteArray(Charsets.UTF_8)

    private fun readRecord(profileId: String, vaultId: String, method: String?): Record? {
        val storage = file(profileId, method)
        val input = try { storage.openRead() }
        catch (_: FileNotFoundException) { return null }
        val buffer = ByteArray(16_385)
        val length = input.use {
            var total = 0
            while (total < buffer.size) {
                val read = it.read(buffer, total, buffer.size - total)
                if (read < 0) break
                total += read
            }
            total
        }
        if (length > 16_384) throw SecurityFailure("damaged_record", "The protected user key is too large")
        val value = JSONObject(String(buffer, 0, length, Charsets.UTF_8))
        val bindingId = value.getString("bindingId")
        val alias = value.getString("alias")
        if (value.getInt("version") != 1 || value.getString("profileId") != profileId
            || value.getString("vaultId") != vaultId || value.getString("protection") != protection(method)
            || value.optString("method", "") != (method ?: "")
            || !uuidPattern.matches(bindingId) || alias != aliasPrefix(profileId, method) + bindingId) {
            throw SecurityFailure("damaged_record", "The protected user key does not match this user")
        }
        return Record(profileId, vaultId, bindingId, alias,
            decode(value.getString("iv"), 12), decode(value.getString("ciphertext"), 48), method)
    }

    private fun writeRecord(record: Record) {
        val storage = file(record.profileId, record.method)
        val dir = storage.baseFile.parentFile!!
        if (!dir.isDirectory && !dir.mkdirs()) throw SecurityFailure("storage_error", "Could not create user security storage")
        val encoded = JSONObject().apply {
            put("version", 1)
            put("profileId", record.profileId)
            put("vaultId", record.vaultId)
            put("bindingId", record.bindingId)
            put("alias", record.alias)
            put("protection", protection(record.method))
            if (record.method != null) put("method", record.method)
            put("iv", Base64.encodeToString(record.iv, Base64.NO_WRAP))
            put("ciphertext", Base64.encodeToString(record.ciphertext, Base64.NO_WRAP))
        }.toString().toByteArray(Charsets.UTF_8)
        val output = storage.startWrite()
        try {
            output.write(encoded)
            storage.finishWrite(output)
        } catch (error: Exception) {
            storage.failWrite(output)
            throw SecurityFailure("storage_error", "Could not save the protected user key")
        }
        // AtomicFile reports some final rename/sync failures only through the system log.
        // Confirm the committed record before reporting that enrollment succeeded.
        val committed = readRecord(record.profileId, record.vaultId, record.method)
        if (committed == null || committed.bindingId != record.bindingId
            || !committed.iv.contentEquals(record.iv) || !committed.ciphertext.contentEquals(record.ciphertext)) {
            throw SecurityFailure("storage_error", "Could not verify the saved protected user key")
        }
    }

    @Suppress("DEPRECATION")
    private fun createKey(alias: String): SecretKey {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        } else {
            spec.setUserAuthenticationValidityDurationSeconds(-1)
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(spec.build())
        }.generateKey()
    }

    fun protect(invoke: Invoke, otherPromptActive: () -> Boolean) = begin(invoke, true, otherPromptActive)
    fun unprotect(invoke: Invoke, otherPromptActive: () -> Boolean) = begin(invoke, false, otherPromptActive)

    private fun begin(invoke: Invoke, protecting: Boolean, otherPromptActive: () -> Boolean) {
        activity.runOnUiThread {
            var plaintext: ByteArray? = null
            var createdAlias: String? = null
            try {
                if (pending != null || otherPromptActive() || !(activity as MainActivity).canPromptForUnlock) {
                    throw SecurityFailure("busy", "Another system prompt is active")
                }
                val (profileId, vaultId) = scope(invoke)
                val method = requestedMethod(invoke)
                if (protecting && method == null) throw SecurityFailure("invalid_method", "Choose a specific device verification method")
                if (method != null && method != "fingerprint") throw SecurityFailure("unsupported", "Independent verification is not available for this method")
                val status = if (method == "fingerprint") fingerprintState() else state()
                if (status != "available") throw SecurityFailure(status, "Strong system biometrics are unavailable")
                val previous = readRecord(profileId, vaultId, method)
                val bindingId: String
                val alias: String
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                if (protecting) {
                    val encoded = invoke.getArgs().getString("secretBase64")
                    if (encoded.length != 44) throw SecurityFailure("invalid_secret", "The user key must contain 32 random bytes")
                    plaintext = decode(encoded, 32)
                    bindingId = UUID.randomUUID().toString()
                    alias = aliasPrefix(profileId, method) + bindingId
                    createdAlias = alias
                    cipher.init(Cipher.ENCRYPT_MODE, createKey(alias))
                } else {
                    val stored = previous ?: throw SecurityFailure("not_configured", "System unlock is not configured for this user")
                    bindingId = stored.bindingId
                    alias = stored.alias
                    val key = keyStore().getKey(alias, null) as? SecretKey
                        ?: throw SecurityFailure("invalidated", "The system key is unavailable. Sign in with your password and enable it again")
                    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, stored.iv))
                }
                cipher.updateAAD(aad(profileId, vaultId, bindingId, method))
                val request = Request(invoke, profileId, vaultId, bindingId, alias, cipher,
                    plaintext, previous?.alias, previous?.ciphertext, method)
                pending = request
                prompt(request)
            } catch (error: Exception) {
                plaintext?.fill(0)
                if (createdAlias != null) try { keyStore().deleteEntry(createdAlias) } catch (_: Exception) { }
                val request = pending
                if (request?.invoke === invoke) fail(request, error) else reject(invoke, error)
            }
        }
    }

    private fun prompt(request: Request) {
        if (request.method == "fingerprint") { promptFingerprint(request); return }
        val english = request.invoke.getArgs().optString("language") == "en"
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(if (english) "Unlock PassEPEE user key" else "解锁 PassEPEE 用户密钥")
            .setSubtitle(if (english) "Use a strong system biometric" else "请使用系统强生物凭据验证")
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setNegativeButtonText(if (english) "Cancel" else "取消")
            .build()
        request.prompt = BiometricPrompt(activity as AppCompatActivity, ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (pending !== request) return
                    try {
                        val cipher = result.cryptoObject?.cipher
                            ?: throw SecurityFailure("protection_failed", "No authenticated cipher was returned")
                        authenticated(request, cipher)
                    } catch (error: Exception) { fail(request, error) }
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (pending !== request) return
                    val code = when (errorCode) {
                        BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                        BiometricPrompt.ERROR_USER_CANCELED,
                        BiometricPrompt.ERROR_CANCELED -> "cancelled"
                        BiometricPrompt.ERROR_LOCKOUT,
                        BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "locked_out"
                        else -> "unavailable"
                    }
                    fail(request, SecurityFailure(code, errString.toString()))
                }
            })
        request.prompt!!.authenticate(info, BiometricPrompt.CryptoObject(request.cipher))
    }

    private fun authenticated(request: Request, cipher: Cipher) {
        if (pending !== request) return
        if (request.protecting) {
            val ciphertext = cipher.doFinal(request.plaintext!!)
            writeRecord(Record(request.profileId, request.vaultId, request.bindingId, request.alias, cipher.iv, ciphertext, request.method))
            if (request.previousAlias != null && request.previousAlias != request.alias) {
                try { keyStore().deleteEntry(request.previousAlias) } catch (_: Exception) { }
            }
            succeed(request, mapOf("bindingId" to request.bindingId, "protection" to protection(request.method)))
        } else {
            val raw = cipher.doFinal(request.ciphertext!!)
            try {
                if (raw.size != 32) throw SecurityFailure("damaged_record", "Invalid recovered user key")
                succeed(request, mapOf("secretBase64" to Base64.encodeToString(raw, Base64.NO_WRAP)))
            } finally { raw.fill(0) }
        }
    }

    @Suppress("DEPRECATION")
    private fun promptFingerprint(request: Request) {
        val english = request.invoke.getArgs().optString("language") == "en"
        val manager = activity.getSystemService(FingerprintManager::class.java)
            ?: throw SecurityFailure("no_hardware", "No fingerprint reader is available")
        val signal = CancellationSignal()
        request.fingerprintSignal = signal
        request.fingerprintDialog = AlertDialog.Builder(activity)
            .setTitle(if (english) "Verify fingerprint" else "指纹验证")
            .setMessage(if (english) "Touch your device fingerprint sensor." else "请将手指放在设备的指纹传感器上。")
            .setNegativeButton(if (english) "Cancel" else "取消") { _, _ -> destroy() }
            .setOnCancelListener { destroy() }
            .create().also { it.show() }
        manager.authenticate(FingerprintManager.CryptoObject(request.cipher), signal, 0,
            object : FingerprintManager.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: FingerprintManager.AuthenticationResult) {
                    if (pending !== request) return
                    try {
                        val cipher = result.cryptoObject?.cipher ?: throw SecurityFailure("protection_failed", "No authenticated fingerprint cipher was returned")
                        authenticated(request, cipher)
                    } catch (error: Exception) { fail(request, error) }
                }
                override fun onAuthenticationFailed() {
                    if (pending === request) request.fingerprintDialog?.setMessage(if (english) "Fingerprint not recognized. Try again." else "指纹未匹配，请重试。")
                }
                override fun onAuthenticationHelp(helpMsgId: Int, helpString: CharSequence) {
                    if (pending === request) request.fingerprintDialog?.setMessage(helpString)
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (pending !== request) return
                    val code = when (errorCode) {
                        FingerprintManager.FINGERPRINT_ERROR_CANCELED -> "cancelled"
                        FingerprintManager.FINGERPRINT_ERROR_LOCKOUT -> "locked_out"
                        else -> "unavailable"
                    }
                    fail(request, SecurityFailure(code, errString.toString()))
                }
            }, Handler(Looper.getMainLooper()))
    }

    private fun dismissFingerprint(request: Request) {
        request.fingerprintDialog?.dismiss()
        request.fingerprintDialog = null
        request.fingerprintSignal?.cancel()
        request.fingerprintSignal = null
    }

    private fun succeed(request: Request, value: Any) {
        if (pending !== request) return
        pending = null
        dismissFingerprint(request)
        request.plaintext?.fill(0)
        request.prompt = null
        request.invoke.resolveObject(value)
    }

    private fun fail(request: Request, error: Exception) {
        if (pending !== request) return
        pending = null
        dismissFingerprint(request)
        request.plaintext?.fill(0)
        request.prompt = null
        if (request.protecting) try { keyStore().deleteEntry(request.alias) } catch (_: Exception) { }
        reject(request.invoke, error)
    }

    private fun reject(invoke: Invoke, error: Exception) {
        when (error) {
            is SecurityFailure -> invoke.reject(error.message, error.code)
            is KeyPermanentlyInvalidatedException -> invoke.reject(
                "System biometrics changed. Sign in with your password and enable system unlock again", "invalidated")
            else -> invoke.reject("Could not protect or recover this user key", "protection_failed")
        }
    }

    fun remove(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                if (pending != null) throw SecurityFailure("busy", "Another authentication request is active")
                val (profileId, _) = scope(invoke)
                val method = requestedMethod(invoke)
                val store = keyStore()
                val prefix = aliasPrefix(profileId, method)
                val aliases = store.aliases().toList().filter {
                    it.startsWith(prefix) && uuidPattern.matches(it.removePrefix(prefix))
                }
                for (alias in aliases) store.deleteEntry(alias)
                val storage = file(profileId, method)
                storage.delete()
                if (storage.baseFile.exists()) throw SecurityFailure("storage_error", "Could not remove the protected user key")
                invoke.resolve()
            } catch (error: Exception) { reject(invoke, error) }
        }
    }

    fun destroy() {
        pending?.let {
            val prompt = it.prompt
            fail(it, SecurityFailure("cancelled", "System verification was cancelled"))
            prompt?.cancelAuthentication()
        }
    }
}
