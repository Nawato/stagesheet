//! StageSheet core: domain models, JSON storage, and the shared error type.
//!
//! Deliberately free of Tauri and GUI system-library dependencies so the
//! model/storage tests compile and run without webkit2gtk/gtk/libsoup. The
//! app crate (`stagesheet_lib`) re-exports these modules and adds the Tauri
//! IPC commands on top.

pub mod error;
pub mod models;
pub mod storage;
