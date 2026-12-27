//! Android in-app update: the Kotlin side checks the latest GitHub release, downloads its APK into the app cache and opens
//! the system installer; the cache is cleared on the next start. Android itself verifies that the APK carries the app's
//! signing key.
use serde_json::Value;
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

struct Handle<R: Runtime>(PluginHandle<R>);

#[tauri::command]
async fn latest<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.state::<Handle<R>>().0.run_mobile_plugin("latest", ()).map_err(|error| error.to_string())
}

#[tauri::command]
async fn install<R: Runtime>(app: AppHandle<R>, url: String) -> Result<Value, String> {
    app.state::<Handle<R>>().0.run_mobile_plugin("install", serde_json::json!({ "url": url })).map_err(|error| error.to_string())
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::<R>::new("apk-update")
        .invoke_handler(tauri::generate_handler![latest, install])
        .setup(|app, api| {
            let handle = api.register_android_plugin("io.github.alijvhr.codenow.update", "UpdatePlugin")?;
            app.manage(Handle(handle));
            Ok(())
        })
        .build()
}
