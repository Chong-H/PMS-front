mod startup;
mod backup;
mod security;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default();
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  let builder = builder.plugin(tauri_plugin_dialog::init());
  #[cfg(target_os = "android")]
  let builder = builder.plugin(startup::android_plugin());
  builder
    .manage(startup::PromptLock::default())
    .invoke_handler(tauri::generate_handler![
      startup::verify_startup,
      startup::verify_data_mode,
      startup::exit_locked_app,
      backup::export_local_backup,
      security::security_capabilities,
      security::open_biometric_enrollment,
      security::protect_unlock_secret,
      security::unprotect_unlock_secret,
      security::remove_unlock_secret,
      security::cancel_device_verification,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
