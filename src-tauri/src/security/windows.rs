use super::{
    decode_secret, BiometricCapability, DeviceMethodCapability, DeviceMethods, ProtectedSecret,
    SecurityCapabilities, SecurityError, UnprotectedSecret,
};
use crate::startup::{windows_hello, PromptResult};
use ::windows::{
    core::{factory, w, HSTRING, PCWSTR},
    Foundation::Uri,
    Security::Credentials::UI::{
        UserConsentVerifier, UserConsentVerifierAvailability as Availability,
    },
    System::Launcher,
    Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
        Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH},
        System::WinRT::IUserConsentVerifierInterop,
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::{Manager, WebviewWindow};
use zeroize::{Zeroize, Zeroizing};

const PROTECTION: &str = "windows-dpapi-hello";
const FINGERPRINT_PROTECTION: &str = "windows-dpapi-fingerprint";
const CREDENTIALS_PROTECTION: &str = "windows-dpapi-credentials";
static TEMP_NUMBER: AtomicU64 = AtomicU64::new(0);
static CANCELLATION: AtomicU64 = AtomicU64::new(0);
mod credentials;
mod fingerprint;
mod identity;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    version: u32,
    profile_id: String,
    vault_id: String,
    binding_id: String,
    protection: String,
    ciphertext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    method: Option<String>,
}

async fn hello_state(window: &WebviewWindow) -> &'static str {
    let operation = windows_hello::on_ui(window, || {
        factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        UserConsentVerifier::CheckAvailabilityAsync()
    })
    .await;
    match operation {
        Ok(operation) => match operation.await {
            Ok(Availability::Available) => "available",
            Ok(Availability::DeviceNotPresent) => "no_hardware",
            Ok(Availability::NotConfiguredForUser) => "not_enrolled",
            _ => "unavailable",
        },
        Err(_) => "unavailable",
    }
}

pub(super) async fn capabilities(window: &WebviewWindow) -> SecurityCapabilities {
    let state = hello_state(window).await;
    SecurityCapabilities {
        platform: "windows".to_string(),
        methods: DeviceMethods {
            hello: DeviceMethodCapability {
                state: state.to_string(),
                can_authenticate: state == "available",
                can_enroll: matches!(state, "available" | "not_enrolled"),
                reason: match state {
                    "available" => "",
                    "not_enrolled" => "windows_hello_not_configured",
                    _ => "windows_hello_unavailable",
                }
                .to_string(),
            },
            face: DeviceMethodCapability::unavailable(
                "unsupported",
                "independent_face_api_unavailable",
            ),
            fingerprint: tauri::async_runtime::spawn_blocking(fingerprint::capability)
                .await
                .unwrap_or_else(|_| {
                    DeviceMethodCapability::unavailable("unavailable", "fingerprint_unavailable")
                }),
            windows: tauri::async_runtime::spawn_blocking(credentials::capability)
                .await
                .unwrap_or_else(|_| {
                    DeviceMethodCapability::unavailable(
                        "unavailable",
                        "windows_credentials_unavailable",
                    )
                }),
        },
        biometric: BiometricCapability {
            state: state.to_string(),
            policy: "windows-hello".to_string(),
            can_select_modality: false,
            protection: PROTECTION.to_string(),
        },
    }
}

pub(super) async fn enroll(window: &WebviewWindow, preferred: &str) -> Result<(), SecurityError> {
    if preferred == "hello" && !matches!(hello_state(window).await, "available" | "not_enrolled") {
        return Err(SecurityError::new(
            "unavailable",
            "Windows Hello setup is unavailable on this device",
        ));
    }
    if preferred == "face" {
        return Err(SecurityError::new(
            "unsupported",
            "Independent face verification is not exposed by the Windows app interface",
        ));
    }
    if preferred == "fingerprint"
        && !tauri::async_runtime::spawn_blocking(fingerprint::capability)
            .await
            .map_err(|_| SecurityError::new("unavailable", "Fingerprint service unavailable"))?
            .can_enroll
    {
        return Err(SecurityError::new(
            "no_hardware",
            "No usable independent fingerprint reader was detected",
        ));
    }
    let uri = match preferred {
        "face" => "ms-settings:signinoptions-launchfaceenrollment",
        "fingerprint" => "ms-settings:signinoptions-launchfingerprintenrollment",
        _ => "ms-settings:signinoptions",
    };
    for target in [uri, "ms-settings:signinoptions"] {
        let operation = windows_hello::on_ui(window, move || {
            Launcher::LaunchUriAsync(&Uri::CreateUri(&HSTRING::from(target))?)
        })
        .await;
        if let Ok(operation) = operation {
            if operation.await.unwrap_or(false) {
                return Ok(());
            }
        }
    }
    Err(SecurityError::new(
        "unavailable",
        "Could not open Windows sign-in settings",
    ))
}

async fn require_presence(window: &WebviewWindow, language: &str) -> Result<(), SecurityError> {
    // Hello is a fresh application gate. DPAPI itself is bound to the logged-on Windows user,
    // not cryptographically to this prompt or a specific biometric modality.
    match windows_hello::authenticate(window, language).await {
        PromptResult::Verified => Ok(()),
        PromptResult::Cancelled => Err(SecurityError::new(
            "cancelled",
            "System verification was cancelled",
        )),
        _ => Err(SecurityError::new(
            "unavailable",
            "Windows Hello verification is unavailable",
        )),
    }
}

async fn require_method(
    window: &WebviewWindow,
    language: &str,
    method: Option<&str>,
) -> Result<(), SecurityError> {
    match method {
        Some("fingerprint") => {
            let request = fingerprint::start()?;
            window.set_focus().map_err(|_| {
                SecurityError::new(
                    "unavailable",
                    "The app must have focus to scan a fingerprint",
                )
            })?;
            tauri::async_runtime::spawn_blocking(move || fingerprint::verify(request))
                .await
                .map_err(|_| {
                    SecurityError::new("unavailable", "Fingerprint verification stopped")
                })?
        }
        Some("face") => Err(SecurityError::new(
            "unsupported",
            "Independent face verification is not available",
        )),
        Some("windows") => {
            window.set_focus().map_err(|_| {
                SecurityError::new("unavailable", "The application window is unavailable")
            })?;
            let handle = window
                .hwnd()
                .map_err(|_| {
                    SecurityError::new("unavailable", "The application window is unavailable")
                })?
                .0 as usize;
            let language = language.to_string();
            tauri::async_runtime::spawn_blocking(move || {
                credentials::verify(
                    ::windows::Win32::Foundation::HWND(handle as *mut _),
                    &language,
                )
            })
            .await
            .map_err(|_| {
                SecurityError::new("unavailable", "Windows password verification stopped")
            })?
        }
        Some("hello") | None => require_presence(window, language).await,
        _ => Err(SecurityError::new(
            "invalid_method",
            "Invalid device verification method",
        )),
    }
}

pub(super) fn cancel_verification() {
    CANCELLATION.fetch_add(1, Ordering::AcqRel);
    fingerprint::cancel();
}

fn check_cancellation(started: u64) -> Result<(), SecurityError> {
    if CANCELLATION.load(Ordering::Acquire) != started {
        Err(SecurityError::new(
            "cancelled",
            "Device verification was cancelled",
        ))
    } else {
        Ok(())
    }
}

fn protection(method: Option<&str>) -> &'static str {
    match method {
        Some("fingerprint") => FINGERPRINT_PROTECTION,
        Some("windows") => CREDENTIALS_PROTECTION,
        _ => PROTECTION,
    }
}

fn binding_id(profile_id: &str, method: Option<&str>) -> String {
    match method {
        Some(method) => format!("windows-dpapi-{method}-{profile_id}"),
        None => format!("windows-dpapi-{profile_id}"),
    }
}

fn record_path(
    window: &WebviewWindow,
    profile_id: &str,
    method: Option<&str>,
) -> Result<PathBuf, SecurityError> {
    // profile_id has already passed the UUID allowlist in the command boundary.
    window
        .path()
        .app_local_data_dir()
        .map(|dir| {
            dir.join("user-security").join(match method {
                Some(method) => format!("{profile_id}.{method}.json"),
                None => format!("{profile_id}.json"),
            })
        })
        .map_err(|_| SecurityError::new("storage_error", "User security storage is unavailable"))
}

fn entropy(profile_id: &str, vault_id: &str, binding_id: &str) -> Vec<u8> {
    format!("PassEPEE.user-security.v1\0{profile_id}\0{vault_id}\0{binding_id}").into_bytes()
}

struct DpapiOutput(CRYPT_INTEGER_BLOB);
impl Drop for DpapiOutput {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            // Windows owns this allocation; clear secret output before releasing it.
            unsafe {
                std::slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize).zeroize();
                let _ = LocalFree(Some(HLOCAL(self.0.pbData.cast())));
            }
        }
    }
}

fn dpapi(
    input: &mut [u8],
    additional: &mut [u8],
    protect: bool,
) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let additional = CRYPT_INTEGER_BLOB {
        cbData: additional.len() as u32,
        pbData: additional.as_mut_ptr(),
    };
    let mut output = DpapiOutput(CRYPT_INTEGER_BLOB::default());
    let result = unsafe {
        if protect {
            CryptProtectData(
                &input,
                w!("PassEPEE local user key"),
                Some(&additional),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                Some(&additional),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        }
    };
    result.map_err(|_| {
        SecurityError::new(
            "protection_failed",
            "Windows could not protect or recover this user key",
        )
    })?;
    if output.0.pbData.is_null() || output.0.cbData == 0 {
        return Err(SecurityError::new(
            "protection_failed",
            "Windows returned an invalid protected key",
        ));
    }
    Ok(Zeroizing::new(unsafe {
        std::slice::from_raw_parts(output.0.pbData, output.0.cbData as usize).to_vec()
    }))
}

fn atomic_write(path: &Path, serialized: &[u8]) -> Result<(), SecurityError> {
    let dir = path
        .parent()
        .ok_or_else(|| SecurityError::new("storage_error", "Invalid security storage path"))?;
    std::fs::create_dir_all(dir).map_err(|_| {
        SecurityError::new("storage_error", "Could not create user security storage")
    })?;
    let temp = dir.join(format!(
        ".security-{}-{}.tmp",
        std::process::id(),
        TEMP_NUMBER.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        output.write_all(serialized)?;
        output.sync_all()?;
        drop(output);
        use std::os::windows::ffi::OsStrExt;
        let from: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            MoveFileExW(
                PCWSTR(from.as_ptr()),
                PCWSTR(to.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(std::io::Error::other)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|_| SecurityError::new("storage_error", "Could not save the protected user key"))
}

fn read_record(
    path: &Path,
    profile_id: &str,
    vault_id: &str,
    method: Option<&str>,
) -> Result<Record, SecurityError> {
    let input = std::fs::File::open(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            SecurityError::new(
                "not_configured",
                "System unlock is not configured for this user",
            )
        } else {
            SecurityError::new("storage_error", "Could not read the protected user key")
        }
    })?;
    let mut serialized = Vec::new();
    input
        .take(16_385)
        .read_to_end(&mut serialized)
        .map_err(|_| {
            SecurityError::new("storage_error", "Could not read the protected user key")
        })?;
    let record: Record = serde_json::from_slice(&serialized)
        .map_err(|_| SecurityError::new("damaged_record", "The protected user key is damaged"))?;
    if serialized.len() > 16_384
        || record.version != 1
        || record.profile_id != profile_id
        || record.vault_id != vault_id
        || record.method.as_deref() != method
        || record.protection != protection(method)
        || record.binding_id != binding_id(profile_id, method)
    {
        return Err(SecurityError::new(
            "damaged_record",
            "The protected user key does not match this user",
        ));
    }
    Ok(record)
}

pub(super) async fn protect(
    window: &WebviewWindow,
    profile_id: &str,
    vault_id: &str,
    secret: &str,
    language: &str,
    method: Option<&str>,
) -> Result<ProtectedSecret, SecurityError> {
    let started = CANCELLATION.load(Ordering::Acquire);
    require_method(window, language, method).await?;
    check_cancellation(started)?;
    let mut raw = decode_secret(secret)?;
    let binding_id = binding_id(profile_id, method);
    let mut additional = entropy(profile_id, vault_id, &binding_id);
    let ciphertext = dpapi(&mut raw, &mut additional, true)?;
    let record = Record {
        version: 1,
        profile_id: profile_id.to_string(),
        vault_id: vault_id.to_string(),
        binding_id: binding_id.clone(),
        protection: protection(method).to_string(),
        ciphertext: STANDARD.encode(&ciphertext),
        method: method.map(str::to_string),
    };
    let serialized = serde_json::to_vec(&record).map_err(|_| {
        SecurityError::new("storage_error", "Could not encode the protected user key")
    })?;
    check_cancellation(started)?;
    atomic_write(&record_path(window, profile_id, method)?, &serialized)?;
    Ok(ProtectedSecret {
        binding_id,
        protection: protection(method).to_string(),
    })
}

pub(super) async fn unprotect(
    window: &WebviewWindow,
    profile_id: &str,
    vault_id: &str,
    language: &str,
    method: Option<&str>,
) -> Result<UnprotectedSecret, SecurityError> {
    let started = CANCELLATION.load(Ordering::Acquire);
    let record = read_record(
        &record_path(window, profile_id, method)?,
        profile_id,
        vault_id,
        method,
    )?;
    require_method(window, language, method).await?;
    check_cancellation(started)?;
    let mut ciphertext = STANDARD
        .decode(&record.ciphertext)
        .map_err(|_| SecurityError::new("damaged_record", "The protected user key is damaged"))?;
    let mut additional = entropy(profile_id, vault_id, &record.binding_id);
    let raw = dpapi(&mut ciphertext, &mut additional, false)?;
    if raw.len() != 32 {
        return Err(SecurityError::new(
            "damaged_record",
            "The protected user key has an invalid length",
        ));
    }
    Ok(UnprotectedSecret {
        secret_base64: STANDARD.encode(&raw),
    })
}

pub(super) fn remove(
    window: &WebviewWindow,
    profile_id: &str,
    method: Option<&str>,
) -> Result<(), SecurityError> {
    match std::fs::remove_file(record_path(window, profile_id, method)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(SecurityError::new(
            "storage_error",
            "Could not remove the protected user key",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_roundtrip_binds_the_encrypted_key_to_its_profile() {
        let mut secret = Zeroizing::new(vec![42u8; 32]);
        let mut scope = entropy("profile-a", "user-security", "binding-a");
        let mut ciphertext = dpapi(&mut secret, &mut scope, true).unwrap();
        assert_ne!(ciphertext.as_slice(), secret.as_slice());
        let recovered = dpapi(&mut ciphertext, &mut scope, false).unwrap();
        assert_eq!(recovered.as_slice(), secret.as_slice());
        let mut wrong_scope = entropy("profile-b", "user-security", "binding-a");
        assert!(dpapi(&mut ciphertext, &mut wrong_scope, false).is_err());
    }

    #[test]
    fn atomic_write_replaces_only_complete_ciphertext_records() {
        let dir =
            std::env::temp_dir().join(format!("passepee-security-write-{}", std::process::id()));
        let path = dir.join("record.json");
        atomic_write(&path, b"first encrypted record").unwrap();
        atomic_write(&path, b"second encrypted record").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second encrypted record");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn device_records_cannot_be_reused_for_another_method_or_a_legacy_unlock() {
        let dir =
            std::env::temp_dir().join(format!("passepee-security-methods-{}", std::process::id()));
        let path = dir.join("record.json");
        for method in [None, Some("fingerprint"), Some("windows"), Some("hello")] {
            let record = Record {
                version: 1,
                profile_id: "profile".into(),
                vault_id: "user-security".into(),
                binding_id: binding_id("profile", method),
                protection: protection(method).into(),
                ciphertext: "opaque encrypted data".into(),
                method: method.map(str::to_string),
            };
            let encoded = serde_json::to_vec(&record).unwrap();
            if method.is_none() {
                assert!(!String::from_utf8_lossy(&encoded).contains("\"method\""));
            }
            atomic_write(&path, &encoded).unwrap();
            assert!(read_record(&path, "profile", "user-security", method).is_ok());
            for other in [
                None,
                Some("face"),
                Some("fingerprint"),
                Some("windows"),
                Some("hello"),
            ] {
                if other != method {
                    assert!(read_record(&path, "profile", "user-security", other).is_err());
                }
            }
        }
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
