use serde::{Deserialize, Serialize};
use tauri::{async_runtime::Mutex, Manager, WebviewWindow};

#[cfg(target_os = "android")]
mod android;
#[cfg(windows)]
mod windows_hello;

#[cfg(target_os = "android")]
use android as platform;
#[cfg(target_os = "android")]
pub use android::plugin as android_plugin;
#[cfg(windows)]
use windows_hello as platform;

#[derive(Default)]
pub struct PromptLock(Mutex<()>);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Availability {
    Available,
    Unconfigured,
    Unavailable,
}

// An installation that has ever required verification must prompt even after enrollment changes.
async fn verification_status(
    dir: &std::path::Path,
    probe: impl std::future::Future<Output = Availability>,
) -> Availability {
    let marker = dir.join("startup-verification-required");
    match marker.try_exists() {
        Ok(true) => Availability::Available,
        Err(_) => Availability::Unavailable,
        Ok(false) => match probe.await {
            Availability::Available => {
                // Record the requirement before presenting the prompt, including a cancelled attempt.
                match std::fs::create_dir_all(dir)
                    .and_then(|_| std::fs::File::create(marker)?.sync_all())
                {
                    Ok(()) => Availability::Available,
                    Err(_) => Availability::Unavailable,
                }
            }
            other => other,
        },
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PromptResult {
    Verified,
    Cancelled,
    Unavailable,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StartupResult {
    Verified,
    Unconfigured,
    Cancelled,
    Unavailable,
}

#[tauri::command]
pub async fn verify_startup(window: WebviewWindow, language: String) -> StartupResult {
    #[cfg(any(windows, target_os = "android"))]
    {
        let lock = window.state::<PromptLock>();
        let Ok(_guard) = lock.0.try_lock() else {
            return StartupResult::Unavailable;
        };
        let Ok(dir) = window.path().app_local_data_dir() else {
            return StartupResult::Unavailable;
        };
        match verification_status(&dir, platform::availability(&window)).await {
            Availability::Available => {}
            Availability::Unconfigured => return StartupResult::Unconfigured,
            Availability::Unavailable => return StartupResult::Unavailable,
        }
        match platform::authenticate(&window, &language).await {
            PromptResult::Verified => StartupResult::Verified,
            PromptResult::Cancelled => StartupResult::Cancelled,
            PromptResult::Unavailable => StartupResult::Unavailable,
        }
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (window, language);
        StartupResult::Unconfigured
    }
}

#[cfg(test)]
mod tests {
    use super::{verification_status, Availability::*};
    use std::future::ready;

    #[test]
    fn removing_enrollment_cannot_disable_a_previously_required_prompt() {
        let dir =
            std::env::temp_dir().join(format!("passepee-verification-test-{}", std::process::id()));
        let check =
            |status| tauri::async_runtime::block_on(verification_status(&dir, ready(status)));
        assert_eq!(check(Unconfigured), Unconfigured);
        assert_eq!(check(Unavailable), Unavailable);
        assert_eq!(check(Available), Available);
        assert_eq!(check(Unconfigured), Available);
        assert_eq!(check(Unavailable), Available);
        std::fs::remove_file(dir.join("startup-verification-required")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}

#[tauri::command]
pub async fn exit_locked_app(window: WebviewWindow) -> Result<(), &'static str> {
    #[cfg(target_os = "android")]
    {
        android::finish(&window).await
    }
    #[cfg(not(target_os = "android"))]
    {
        window.app_handle().exit(0);
        Ok(())
    }
}
