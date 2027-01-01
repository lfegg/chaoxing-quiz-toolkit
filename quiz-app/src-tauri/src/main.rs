#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod review;

use tauri::{webview::NewWindowResponse, WebviewWindowBuilder};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(bridge::Transfers::default())
        .invoke_handler(tauri::generate_handler![
            bridge::select_files,
            bridge::read_chunk,
            bridge::begin_save,
            bridge::write_chunk,
            bridge::cancel_transfer,
            bridge::open_external,
            review::review_questions,
        ])
        .setup(|app| {
            let config = &app.config().app.windows[0];
            WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(|url| {
                    url.origin().ascii_serialization() == "https://tauri.localhost"
                        || (cfg!(debug_assertions)
                            && url.origin().ascii_serialization() == "http://127.0.0.1:18781")
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("拾题启动失败，请检查 WebView2 运行环境");
}
