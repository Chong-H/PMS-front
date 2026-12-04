use tauri::WebviewWindow;

/// The caller provides only an encrypted vault envelope, never its password or key.
#[tauri::command]
pub async fn export_local_backup(
    window: WebviewWindow,
    contents: String,
    file_name: String,
) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::{plugin::PluginHandle, Manager, Wry};
        window
            .state::<PluginHandle<Wry>>()
            .run_mobile_plugin_async(
                "exportBackup",
                serde_json::json!({ "contents": contents, "fileName": file_name }),
            )
            .await
            .map_err(|_| "Could not save the encrypted backup".to_string())
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use std::io::Write;
        use tauri::Manager;
        use tauri_plugin_dialog::DialogExt;

        let app = window.app_handle().clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(file) = app
                .dialog()
                .file()
                .set_file_name(&file_name)
                .add_filter("Encrypted PassEPEE backup", &["json"])
                .blocking_save_file()
            else {
                return Ok(false);
            };
            let path = file
                .into_path()
                .map_err(|_| "Invalid backup file location".to_string())?;
            let mut output = std::fs::File::create(path)
                .map_err(|_| "Could not create the backup file".to_string())?;
            output
                .write_all(contents.as_bytes())
                .and_then(|_| output.sync_all())
                .map_err(|_| "Could not write the backup file".to_string())?;
            Ok(true)
        })
        .await
        .map_err(|_| "Could not open the backup save dialog".to_string())?
    }
    #[cfg(target_os = "ios")]
    {
        let _ = (window, contents, file_name);
        Err("Backup export is not available on this platform".to_string())
    }
}
