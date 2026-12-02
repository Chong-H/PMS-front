use super::{Availability, PromptResult};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    webview::PageLoadEvent,
    Manager, WebviewWindow, Wry,
};

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("startup-auth")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.pc.pmsdev", "StartupAuthPlugin")?;
            app.manage(handle);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            let Some(number) = payload
                .url()
                .query_pairs()
                .find(|(key, _)| key == "pmsLaunch")
                .and_then(|(_, value)| value.parse::<i64>().ok())
            else {
                return;
            };
            let plugin = webview.state::<PluginHandle<Wry>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = plugin
                    .run_mobile_plugin_async::<()>(
                        "launchPageLoaded",
                        serde_json::json!({ "number": number }),
                    )
                    .await
                {
                    log::error!("Could not reveal the reopened Android window: {error}");
                }
            });
        })
        .build()
}

pub async fn availability(window: &WebviewWindow) -> Availability {
    window
        .state::<PluginHandle<Wry>>()
        .run_mobile_plugin_async("availability", ())
        .await
        .unwrap_or(Availability::Unavailable)
}

pub async fn authenticate(window: &WebviewWindow, language: &str) -> PromptResult {
    window
        .state::<PluginHandle<Wry>>()
        .run_mobile_plugin_async("authenticate", serde_json::json!({ "language": language }))
        .await
        .unwrap_or(PromptResult::Unavailable)
}

pub async fn finish(window: &WebviewWindow) -> Result<(), &'static str> {
    window
        .state::<PluginHandle<Wry>>()
        .run_mobile_plugin_async("finishLocked", ())
        .await
        .map_err(|_| "Could not close the app")
}
