use super::{Availability, PromptResult};
use tauri::{async_runtime::channel, WebviewWindow};
use windows::{
    core::{factory, Error, Result as WinResult, HSTRING},
    Security::Credentials::UI::{
        UserConsentVerificationResult as Verification, UserConsentVerifier,
        UserConsentVerifierAvailability as Status,
    },
    Win32::{
        Foundation::{E_FAIL, E_NOINTERFACE, REGDB_E_CLASSNOTREG},
        System::WinRT::IUserConsentVerifierInterop,
    },
};
use windows_future::IAsyncOperation;

// Start WinRT operations on the window's COM-initialized UI thread, then await off-thread.
pub(crate) async fn on_ui<T: Send + 'static>(
    window: &WebviewWindow,
    start: impl FnOnce() -> WinResult<T> + Send + 'static,
) -> WinResult<T> {
    let (sender, mut receiver) = channel(1);
    window
        .run_on_main_thread(move || {
            let _ = sender.try_send(start());
        })
        .map_err(|_| Error::from_hresult(E_FAIL))?;
    receiver
        .recv()
        .await
        .ok_or_else(|| Error::from_hresult(E_FAIL))?
}

pub async fn availability(window: &WebviewWindow) -> Availability {
    let operation = on_ui(window, || {
        // Older Windows versions may support the UWP API but lack its desktop HWND interface.
        factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        UserConsentVerifier::CheckAvailabilityAsync()
    })
    .await;
    match operation {
        Err(e) if matches!(e.code(), E_NOINTERFACE | REGDB_E_CLASSNOTREG) => {
            Availability::Unconfigured
        }
        Ok(op) => match op.await {
            Ok(Status::Available) => Availability::Available,
            Ok(
                Status::DeviceNotPresent | Status::NotConfiguredForUser | Status::DisabledByPolicy,
            ) => Availability::Unconfigured,
            _ => Availability::Unavailable,
        },
        Err(_) => Availability::Unavailable,
    }
}

pub async fn authenticate(window: &WebviewWindow, language: &str) -> PromptResult {
    let owner = window.clone();
    let message = HSTRING::from(if language == "en" {
        "Verify your identity to unlock PassEPEE"
    } else {
        "请验证身份以解锁 PassEPEE"
    });
    let operation = on_ui(window, move || {
        let hwnd = owner.hwnd().map_err(|_| Error::from_hresult(E_FAIL))?;
        let verifier = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        // The HWND belongs to this live Tauri window and the prompt is created on its thread.
        unsafe {
            verifier
                .RequestVerificationForWindowAsync::<IAsyncOperation<Verification>>(hwnd, &message)
        }
    })
    .await;
    match operation {
        Ok(op) => match op.await {
            Ok(Verification::Verified) => PromptResult::Verified,
            Ok(Verification::Canceled) => PromptResult::Cancelled,
            _ => PromptResult::Unavailable,
        },
        Err(_) => PromptResult::Unavailable,
    }
}
