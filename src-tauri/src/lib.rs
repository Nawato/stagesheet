//! StageSheet backend library.
//!
//! `main.rs` (desktop) and the mobile entry points both call [`run`], which is
//! why this lives in `lib.rs` rather than next to `main`.

mod commands;
mod vector_pdf;

// Core models/storage/error live in the Tauri-free `stagesheet-core` crate;
// these keep the existing `crate::models::…` etc. paths working here.
pub(crate) use stagesheet_core::{error, models, storage};

pub use stagesheet_core::error::AppError;
pub use stagesheet_core::models::{
    Artist, DEFAULT_LOGO_WIDTH_MM, LOGO_MAX_WIDTH_MM, LOGO_MIN_WIDTH_MM, LogoAlignment, LogoConfig,
    Setlist, SetlistItem, Song,
};
pub use stagesheet_core::storage::Storage;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .handle()
                .path()
                .app_data_dir()
                .map_err(|_| AppError::AppDataDirUnavailable)?;
            app.manage(Storage::new(app_data_dir.join("stagesheet")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_songs,
            commands::save_song,
            commands::delete_song,
            commands::list_artists,
            commands::save_artist,
            commands::delete_artist,
            commands::list_setlists,
            commands::get_setlist,
            commands::save_setlist,
            commands::delete_setlist,
            commands::reorder_items,
            commands::setlist_duration,
            commands::import_logo,
            commands::remove_logo,
            commands::render_vector_pdf,
        ])
        .run(tauri::generate_context!())
        .expect("error while running StageSheet");
}
