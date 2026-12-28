mod fsops;
mod ssh;
mod terminal;

use fsops::{Entry, FileText, Target};
use ssh::{Output, Pool};
use tauri::{State, ipc::Channel};
use terminal::{Event, Input, Terminals};

#[tauri::command]
async fn ssh_fingerprint(host: String, port: u16) -> Result<String, String> {
    ssh::host_fingerprint(&host, port).await
}

#[tauri::command]
async fn ssh_forget(id: String, pool: State<'_, Pool>) -> Result<(), String> {
    pool.drop_profile(&id).await;
    Ok(())
}

#[tauri::command]
async fn fs_home(target: Target, pool: State<'_, Pool>) -> Result<String, String> {
    fsops::home(&pool, &target).await
}

#[tauri::command]
async fn fs_list(target: Target, path: String, pool: State<'_, Pool>) -> Result<Vec<Entry>, String> {
    fsops::list(&pool, &target, &path).await
}

#[tauri::command]
async fn fs_read(target: Target, path: String, pool: State<'_, Pool>) -> Result<FileText, String> {
    fsops::read(&pool, &target, &path).await
}

#[tauri::command]
async fn fs_bytes(target: Target, path: String, pool: State<'_, Pool>) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(fsops::bytes(&pool, &target, &path).await?))
}

#[tauri::command]
async fn fs_write(target: Target, path: String, content: String, expected: Option<String>, pool: State<'_, Pool>) -> Result<String, String> {
    fsops::write(&pool, &target, &path, &content, expected.as_deref()).await
}

#[tauri::command]
async fn fs_create(target: Target, path: String, directory: bool, pool: State<'_, Pool>) -> Result<(), String> {
    fsops::create(&pool, &target, &path, directory).await
}

#[tauri::command]
async fn fs_rename(target: Target, from: String, to: String, pool: State<'_, Pool>) -> Result<(), String> {
    fsops::rename(&pool, &target, &from, &to).await
}

#[tauri::command]
async fn fs_delete(target: Target, path: String, pool: State<'_, Pool>) -> Result<(), String> {
    fsops::delete(&pool, &target, &path).await
}

#[tauri::command]
async fn run_command(target: Target, cwd: String, args: Vec<String>, input: Option<String>, seconds: Option<u64>, pool: State<'_, Pool>) -> Result<Output, String> {
    fsops::run(&pool, &target, &cwd, &args, input.as_deref(), seconds.unwrap_or(120)).await
}

#[tauri::command]
async fn term_start(target: Target, cwd: String, id: String, cols: u16, rows: u16, events: Channel<Event>, pool: State<'_, Pool>, terminals: State<'_, Terminals>) -> Result<(), String> {
    terminal::start(&pool, &terminals, target, cwd, id, cols, rows, events).await
}

#[tauri::command]
async fn term_input(id: String, input: Input, terminals: State<'_, Terminals>) -> Result<(), String> {
    terminals.send(&id, input).await
}

#[tauri::command]
async fn term_close(id: String, terminals: State<'_, Terminals>) -> Result<(), String> {
    terminals.close(&id).await;
    Ok(())
}

/// How this build updates itself: "nsis", "appimage" and "deb" through the Tauri updater, "android" through the APK
/// plugin; None for builds without an updater (dev builds, other bundles).
#[tauri::command]
fn update_platform() -> Option<&'static str> {
    if cfg!(target_os = "android") {
        return Some("android");
    }
    match tauri::utils::platform::bundle_type()? {
        tauri::utils::config::BundleType::Nsis => Some("nsis"),
        tauri::utils::config::BundleType::AppImage => Some("appimage"),
        tauri::utils::config::BundleType::Deb => Some("deb"),
        _ => None,
    }
}

/// The Windows updater keeps the installer in `%TEMP%\CodeNow-<version>-updater-*` and exits; remove those folders once
/// the app runs again. (On Linux the updater removes its temporary files itself; the Android plugin removes its download.)
fn remove_update_leftovers(app_name: &str) {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else { return };
    let prefix = format!("{app_name}-");
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && name.contains("-updater-") && entry.path().is_dir() {
            // An installer that is still running keeps its folder; the next start removes it.
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_apk_update::init());
    builder
        .setup(|app| {
            let name = app.package_info().name.clone();
            std::thread::spawn(move || remove_update_leftovers(&name));
            Ok(())
        })
        .manage(Pool::default())
        .manage(Terminals::default())
        .invoke_handler(tauri::generate_handler![
            ssh_fingerprint, ssh_forget, fs_home, fs_list, fs_read, fs_bytes, fs_write, fs_create, fs_rename, fs_delete, run_command,
            term_start, term_input, term_close, update_platform
        ])
        .run(tauri::generate_context!())
        .expect("Could not start CodeNow");
}
