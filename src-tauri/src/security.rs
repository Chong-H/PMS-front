use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};
use zeroize::Zeroizing;

#[cfg(windows)]
mod windows;

const VAULT_ID: &str = "user-security";

#[derive(Debug, Serialize)]
pub struct SecurityError {
    code: String,
    message: String,
}

impl SecurityError {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }

    #[cfg(not(any(windows, target_os = "android")))]
    fn unsupported() -> Self {
        Self::new(
            "unsupported",
            "System authentication is unavailable on this platform",
        )
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiometricCapability {
    state: String,
    policy: String,
    can_select_modality: bool,
    protection: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceMethodCapability {
    state: String,
    can_authenticate: bool,
    can_enroll: bool,
    reason: String,
}

impl DeviceMethodCapability {
    #[cfg(not(target_os = "android"))]
    fn unavailable(state: &str, reason: &str) -> Self {
        Self {
            state: state.to_string(),
            can_authenticate: false,
            can_enroll: false,
            reason: reason.to_string(),
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct DeviceMethods {
    face: DeviceMethodCapability,
    fingerprint: DeviceMethodCapability,
    windows: DeviceMethodCapability,
    hello: DeviceMethodCapability,
}

#[derive(Serialize, Deserialize)]
pub struct SecurityCapabilities {
    platform: String,
    biometric: BiometricCapability,
    methods: DeviceMethods,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedSecret {
    binding_id: String,
    protection: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnprotectedSecret {
    secret_base64: String,
}

fn validate_scope(profile_id: &str, vault_id: &str) -> Result<(), SecurityError> {
    // An exact UUID allowlist prevents paths, aliases, or other applications' records being selected.
    if profile_id.len() != 36
        || !profile_id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()
            }
        })
        || vault_id != VAULT_ID
    {
        return Err(SecurityError::new(
            "invalid_scope",
            "Invalid user security profile",
        ));
    }
    Ok(())
}

fn validate_method(method: Option<&str>, enrollment: bool) -> Result<(), SecurityError> {
    if matches!(method, Some("face" | "fingerprint" | "windows" | "hello"))
        || (!enrollment && method.is_none())
    {
        Ok(())
    } else {
        Err(SecurityError::new(
            "invalid_method",
            "Choose a specific device verification method",
        ))
    }
}

fn decode_secret(value: &str) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    if value.len() != 44 {
        return Err(SecurityError::new(
            "invalid_secret",
            "The user key must contain 32 random bytes",
        ));
    }
    let bytes = Zeroizing::new(
        STANDARD
            .decode(value)
            .map_err(|_| SecurityError::new("invalid_secret", "Invalid user key encoding"))?,
    );
    if bytes.len() != 32 || STANDARD.encode(&bytes) != value {
        return Err(SecurityError::new(
            "invalid_secret",
            "Invalid user key encoding",
        ));
    }
    Ok(bytes)
}

#[cfg(target_os = "android")]
async fn android_call<T: serde::de::DeserializeOwned>(
    window: &WebviewWindow,
    command: &str,
    payload: serde_json::Value,
) -> Result<T, SecurityError> {
    use tauri::{
        plugin::{mobile::PluginInvokeError, PluginHandle},
        Wry,
    };
    window
        .state::<PluginHandle<Wry>>()
        .run_mobile_plugin_async(command, payload)
        .await
        .map_err(|error| match error {
            PluginInvokeError::InvokeRejected(response) => SecurityError {
                code: response.code.unwrap_or_else(|| "unavailable".to_string()),
                message: response
                    .message
                    .unwrap_or_else(|| "System authentication failed".to_string()),
            },
            _ => SecurityError::new(
                "unavailable",
                "Could not contact the system authentication service",
            ),
        })
}

#[tauri::command]
pub async fn security_capabilities(
    window: WebviewWindow,
) -> Result<SecurityCapabilities, SecurityError> {
    #[cfg(target_os = "android")]
    {
        return android_call(&window, "securityCapabilities", serde_json::json!({})).await;
    }
    #[cfg(windows)]
    {
        return Ok(windows::capabilities(&window).await);
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = window;
        Ok(SecurityCapabilities {
            platform: "unsupported".to_string(),
            methods: DeviceMethods {
                face: DeviceMethodCapability::unavailable("unsupported", "platform_unsupported"),
                fingerprint: DeviceMethodCapability::unavailable(
                    "unsupported",
                    "platform_unsupported",
                ),
                windows: DeviceMethodCapability::unavailable("unsupported", "platform_unsupported"),
                hello: DeviceMethodCapability::unavailable("unsupported", "platform_unsupported"),
            },
            biometric: BiometricCapability {
                state: "unsupported".to_string(),
                policy: "unsupported".to_string(),
                can_select_modality: false,
                protection: "unsupported".to_string(),
            },
        })
    }
}

#[tauri::command]
pub async fn open_biometric_enrollment(
    window: WebviewWindow,
    preferred: String,
) -> Result<(), SecurityError> {
    if !matches!(
        preferred.as_str(),
        "face" | "fingerprint" | "system" | "hello"
    ) {
        return Err(SecurityError::new(
            "invalid_method",
            "Invalid system enrollment method",
        ));
    }
    let lock = window.state::<crate::startup::PromptLock>();
    let _guard = lock
        .0
        .try_lock()
        .map_err(|_| SecurityError::new("busy", "Another authentication request is active"))?;
    #[cfg(target_os = "android")]
    {
        return android_call(
            &window,
            "openBiometricEnrollment",
            serde_json::json!({ "preferred": preferred }),
        )
        .await;
    }
    #[cfg(windows)]
    {
        return windows::enroll(&window, &preferred).await;
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = window;
        Err(SecurityError::unsupported())
    }
}

#[tauri::command]
pub async fn protect_unlock_secret(
    window: WebviewWindow,
    profile_id: String,
    vault_id: String,
    secret_base64: String,
    language: String,
    method: Option<String>,
) -> Result<ProtectedSecret, SecurityError> {
    let secret = Zeroizing::new(secret_base64);
    validate_scope(&profile_id, &vault_id)?;
    validate_method(method.as_deref(), true)?;
    let _validated = decode_secret(&secret)?;
    let lock = window.state::<crate::startup::PromptLock>();
    let _guard = lock
        .0
        .try_lock()
        .map_err(|_| SecurityError::new("busy", "Another authentication request is active"))?;
    #[cfg(target_os = "android")]
    {
        return android_call(&window, "protectUnlockSecret", serde_json::json!({
        "profileId": profile_id, "vaultId": vault_id, "secretBase64": secret.as_str(), "language": language, "method": method,
    })).await;
    }
    #[cfg(windows)]
    {
        return windows::protect(
            &window,
            &profile_id,
            &vault_id,
            &secret,
            &language,
            method.as_deref(),
        )
        .await;
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = language;
        Err(SecurityError::unsupported())
    }
}

#[tauri::command]
pub async fn unprotect_unlock_secret(
    window: WebviewWindow,
    profile_id: String,
    vault_id: String,
    language: String,
    method: Option<String>,
) -> Result<UnprotectedSecret, SecurityError> {
    validate_scope(&profile_id, &vault_id)?;
    validate_method(method.as_deref(), false)?;
    let lock = window.state::<crate::startup::PromptLock>();
    let _guard = lock
        .0
        .try_lock()
        .map_err(|_| SecurityError::new("busy", "Another authentication request is active"))?;
    #[cfg(target_os = "android")]
    {
        return android_call(
            &window,
            "unprotectUnlockSecret",
            serde_json::json!({
                "profileId": profile_id, "vaultId": vault_id, "language": language, "method": method,
            }),
        )
        .await;
    }
    #[cfg(windows)]
    {
        return windows::unprotect(
            &window,
            &profile_id,
            &vault_id,
            &language,
            method.as_deref(),
        )
        .await;
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = language;
        Err(SecurityError::unsupported())
    }
}

#[tauri::command]
pub async fn remove_unlock_secret(
    window: WebviewWindow,
    profile_id: String,
    vault_id: String,
    method: Option<String>,
) -> Result<(), SecurityError> {
    validate_scope(&profile_id, &vault_id)?;
    validate_method(method.as_deref(), false)?;
    let lock = window.state::<crate::startup::PromptLock>();
    let _guard = lock
        .0
        .try_lock()
        .map_err(|_| SecurityError::new("busy", "Another authentication request is active"))?;
    #[cfg(target_os = "android")]
    {
        return android_call(
            &window,
            "removeUnlockSecret",
            serde_json::json!({ "profileId": profile_id, "vaultId": vault_id, "method": method }),
        )
        .await;
    }
    #[cfg(windows)]
    {
        return windows::remove(&window, &profile_id, method.as_deref());
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        Err(SecurityError::unsupported())
    }
}

#[tauri::command]
pub async fn cancel_device_verification(window: WebviewWindow) -> Result<(), SecurityError> {
    // Do not acquire PromptLock: cancellation must be able to interrupt its owner.
    #[cfg(target_os = "android")]
    {
        return android_call(&window, "cancelDeviceVerification", serde_json::json!({})).await;
    }
    #[cfg(windows)]
    {
        let _ = window;
        windows::cancel_verification();
        return Ok(());
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = window;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_cannot_escape_the_profile_directory() {
        let uuid = "01234567-89ab-4cde-8fab-0123456789ab";
        assert!(validate_scope(uuid, VAULT_ID).is_ok());
        for invalid in [
            "../profile",
            "",
            "01234567-89ab-4cde-8fab-0123456789AB",
            "01234567/89ab/4cde/8fab/0123456789ab",
        ] {
            assert!(validate_scope(invalid, VAULT_ID).is_err());
        }
        assert!(validate_scope(uuid, "../vault").is_err());
    }

    #[test]
    fn only_canonical_256_bit_user_secrets_are_accepted() {
        let encoded = STANDARD.encode([42u8; 32]);
        assert_eq!(decode_secret(&encoded).unwrap().len(), 32);
        for invalid in [
            "password",
            &STANDARD.encode([0u8; 31]),
            &STANDARD.encode([0u8; 33]),
            "___________________________________________=",
        ] {
            assert!(decode_secret(invalid).is_err());
        }
    }

    #[test]
    fn new_enrollments_cannot_use_legacy_or_generic_device_verification() {
        for method in ["face", "fingerprint", "windows", "hello"] {
            assert!(validate_method(Some(method), true).is_ok());
            assert!(validate_method(Some(method), false).is_ok());
        }
        assert!(validate_method(None, true).is_err());
        assert!(validate_method(None, false).is_ok());
        for method in ["system", "biometric", "../fingerprint", ""] {
            assert!(validate_method(Some(method), true).is_err());
            assert!(validate_method(Some(method), false).is_err());
        }
    }
}
