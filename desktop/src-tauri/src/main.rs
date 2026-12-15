// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod commands;
mod launchd;
mod menu;
mod shell;
mod stackd;
mod window;

fn main() {
    launchd::adopt_login_path();
    tauri::Builder::default()
        .manage(commands::Bridge::default())
        .manage(commands::StackdLatest::default())
        .manage(commands::StackdAutostart::default())
        .manage(shell::Shell::default())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(shell::global_shortcut_plugin())
        .setup(|app| {
            commands::start_stackd_watch(app.handle().clone());
            shell::setup(app.handle());
            menu::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::log_line,
            commands::subscribe_output,
            commands::ack_output,
            commands::connect,
            commands::disconnect,
            commands::list_panes,
            commands::set_visible,
            commands::write,
            commands::resize,
            commands::capture,
            commands::pane_cursor,
            commands::pane_modes,
            commands::clipboard_paste,
            commands::paste_text,
            commands::stage_drops,
            commands::stackd_latest,
            commands::stackd_command,
            commands::stackd_login_status,
            commands::stackd_set_login,
            commands::stackd_start_now,
            commands::stackd_autostart,
            commands::stackd_restart,
            commands::open_url,
            commands::open_in_editor,
            commands::read_settings,
            commands::write_settings,
            commands::open_settings_file,
            commands::read_repo_config,
            commands::write_repo_config,
            shell::set_tray,
            shell::notify_show,
            shell::tray_fit,
            shell::tray_select,
            shell::tray_open,
            window::window_frame,
            window::set_window_mode,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Stack desktop");
}
