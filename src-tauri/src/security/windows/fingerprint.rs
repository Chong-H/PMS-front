//! Dedicated Windows Biometric Framework fingerprint verification. No sample data is exposed.
use crate::security::{DeviceMethodCapability, SecurityError};
use ::windows::Win32::{
    Devices::BiometricFramework::{
        WinBioCancel, WinBioCloseSession, WinBioEnumBiometricUnits, WinBioEnumEnrollments,
        WinBioFree, WinBioOpenSession, WinBioVerify, WINBIO_E_CANCELED, WINBIO_E_UNKNOWN_ID,
        WINBIO_IDENTITY, WINBIO_POOL_SYSTEM, WINBIO_UNIT_SCHEMA,
    },
    Security::{CopySid, PSID},
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

// These SDK constants are C preprocessor macros rather than metadata constants.
const FINGERPRINT: u32 = 0x00000008;
const ID_TYPE_SID: u32 = 3;
const SUBTYPE_ANY: u8 = 0xff;
static ACTIVE: Mutex<Option<Arc<Attempt>>> = Mutex::new(None);

struct Attempt {
    cancelled: AtomicBool,
    done: AtomicBool,
    session: Mutex<Option<u32>>,
}

pub(super) struct VerificationRequest(Arc<Attempt>);

impl Drop for VerificationRequest {
    fn drop(&mut self) {
        self.0.done.store(true, Ordering::Release);
        if let Ok(mut active) = ACTIVE.lock() {
            if active
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, &self.0))
            {
                *active = None;
            }
        }
    }
}

impl VerificationRequest {
    fn check_cancelled(&self) -> Result<(), SecurityError> {
        if self.0.cancelled.load(Ordering::Acquire) {
            Err(SecurityError::new(
                "cancelled",
                "Fingerprint verification was cancelled or timed out",
            ))
        } else {
            Ok(())
        }
    }
}

pub(super) fn start() -> Result<VerificationRequest, SecurityError> {
    let attempt = Arc::new(Attempt {
        cancelled: AtomicBool::new(false),
        done: AtomicBool::new(false),
        session: Mutex::new(None),
    });
    let mut active = ACTIVE
        .lock()
        .map_err(|_| SecurityError::new("busy", "Fingerprint verification is busy"))?;
    if active.is_some() {
        return Err(SecurityError::new(
            "busy",
            "Fingerprint verification is busy",
        ));
    }
    *active = Some(attempt.clone());
    Ok(VerificationRequest(attempt))
}

struct Session(u32, Option<Arc<Attempt>>);
impl Drop for Session {
    fn drop(&mut self) {
        // Hold the same lock as cancellation while closing, so a watcher never cancels
        // a closed handle that Windows could already have reused for another session.
        if let Some(attempt) = &self.1 {
            if let Ok(mut active) = attempt.session.lock() {
                *active = None;
                unsafe {
                    let _ = WinBioCloseSession(self.0);
                }
                return;
            }
        }
        unsafe {
            let _ = WinBioCloseSession(self.0);
        }
    }
}
fn identity() -> Result<WINBIO_IDENTITY, SecurityError> {
    let account = super::identity::AccountIdentity::current()?;
    let mut identity = WINBIO_IDENTITY::default();
    unsafe {
        identity.Type = ID_TYPE_SID;
        identity.Value.AccountSid.Size = account.len;
        CopySid(
            68,
            PSID(identity.Value.AccountSid.Data.as_mut_ptr().cast()),
            account.as_psid(),
        )
        .map_err(|_| SecurityError::new("unavailable", "Could not identify the Windows session"))?;
    }
    Ok(identity)
}

fn units() -> Result<Vec<u32>, SecurityError> {
    let mut array: *mut WINBIO_UNIT_SCHEMA = std::ptr::null_mut();
    let mut count = 0;
    unsafe {
        WinBioEnumBiometricUnits(FINGERPRINT, &mut array, &mut count)
            .map_err(|_| SecurityError::new("unavailable", "Fingerprint service is unavailable"))?;
        let ids = if array.is_null() || count == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(array, count)
                .iter()
                .filter(|unit| unit.PoolType == WINBIO_POOL_SYSTEM.0)
                .map(|unit| unit.UnitId)
                .collect()
        };
        if !array.is_null() {
            let _ = WinBioFree(array.cast());
        }
        Ok(ids)
    }
}
fn session() -> Result<Session, SecurityError> {
    unsafe { WinBioOpenSession(FINGERPRINT, WINBIO_POOL_SYSTEM, 0, None, None) }
        .map(|handle| Session(handle, None))
        .map_err(|_| {
            SecurityError::new(
                "unavailable",
                "Independent fingerprint verification is unavailable",
            )
        })
}

pub(super) fn capability() -> DeviceMethodCapability {
    let result = (|| {
        let units = units()?;
        if units.is_empty() {
            return Ok(DeviceMethodCapability::unavailable(
                "no_hardware",
                "fingerprint_hardware_missing",
            ));
        }
        let session = session()?;
        let identity = identity()?;
        for unit in units {
            let mut subfactors: *mut u8 = std::ptr::null_mut();
            let mut count = 0;
            let result = unsafe {
                WinBioEnumEnrollments(
                    session.0,
                    unit,
                    &identity,
                    &mut subfactors,
                    Some(&mut count),
                )
            };
            if !subfactors.is_null() {
                unsafe {
                    let _ = WinBioFree(subfactors.cast());
                }
            }
            match result {
                Ok(()) if count > 0 => {
                    return Ok(DeviceMethodCapability {
                        state: "available".to_string(),
                        can_authenticate: true,
                        can_enroll: true,
                        reason: String::new(),
                    })
                }
                Ok(()) => {}
                Err(error) if error.code() == WINBIO_E_UNKNOWN_ID => {}
                Err(_) => {
                    return Err(SecurityError::new(
                        "unavailable",
                        "Fingerprint enrollment cannot be queried",
                    ))
                }
            }
        }
        Ok(DeviceMethodCapability {
            state: "not_enrolled".to_string(),
            can_authenticate: false,
            can_enroll: true,
            reason: "fingerprint_not_enrolled".to_string(),
        })
    })();
    result.unwrap_or_else(|_: SecurityError| {
        DeviceMethodCapability::unavailable("unavailable", "fingerprint_unavailable")
    })
}

pub(super) fn cancel() {
    if let Ok(active) = ACTIVE.lock() {
        if let Some(attempt) = active.as_ref() {
            attempt.cancelled.store(true, Ordering::Release);
            cancel_session(attempt);
        }
    }
}

fn cancel_session(attempt: &Attempt) {
    if let Ok(session) = attempt.session.lock() {
        if let Some(session) = *session {
            unsafe {
                let _ = WinBioCancel(session);
            }
        }
    }
}

pub(super) fn verify(request: VerificationRequest) -> Result<(), SecurityError> {
    request.check_cancelled()?;
    if !capability().can_authenticate {
        return Err(SecurityError::new(
            "unavailable",
            "An enrolled independent fingerprint reader is required",
        ));
    }
    request.check_cancelled()?;
    let mut session = session()?;
    let identity = identity()?;
    *request
        .0
        .session
        .lock()
        .map_err(|_| SecurityError::new("busy", "Fingerprint verification is busy"))? =
        Some(session.0);
    session.1 = Some(request.0.clone());
    request.check_cancelled()?;
    let attempt = request.0.clone();
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        while !attempt.done.load(Ordering::Acquire) {
            if started.elapsed() >= std::time::Duration::from_secs(30) {
                attempt.cancelled.store(true, Ordering::Release);
            }
            if attempt.cancelled.load(Ordering::Acquire) {
                cancel_session(&attempt);
            }
            // Retry cancellation across the small gap before WinBioVerify starts.
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    });
    let mut matched = 0u8;
    let mut unit = 0;
    let mut reject_detail = 0;
    let result = unsafe {
        WinBioVerify(
            session.0,
            &identity,
            SUBTYPE_ANY,
            Some(&mut unit),
            Some(&mut matched),
            Some(&mut reject_detail),
        )
    };
    request.0.done.store(true, Ordering::Release);
    request.check_cancelled()?;
    match result {
        Ok(()) if matched != 0 => Ok(()),
        Err(error) if error.code() == WINBIO_E_CANCELED => Err(SecurityError::new(
            "cancelled",
            "Fingerprint verification was cancelled or timed out",
        )),
        _ => Err(SecurityError::new(
            "no_match",
            "The fingerprint did not match the current Windows session",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_a_worker_starts_cannot_later_start_a_sensor_capture() {
        let request = start().unwrap();
        cancel();
        assert_eq!(request.check_cancelled().unwrap_err().code, "cancelled");
        assert_eq!(verify(request).unwrap_err().code, "cancelled");
        assert!(ACTIVE.lock().unwrap().is_none());
    }

    #[test]
    fn hardware_and_enrollment_queries_do_not_request_a_fingerprint_sample() {
        let detected = capability();
        assert!(matches!(
            detected.state.as_str(),
            "available" | "not_enrolled" | "no_hardware" | "unavailable"
        ));
        assert_eq!(detected.can_authenticate, detected.state == "available");
        assert_eq!(
            detected.can_enroll,
            matches!(detected.state.as_str(), "available" | "not_enrolled")
        );
    }
}
