use std::path::PathBuf;

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

pub async fn pick_file<R, F>(app: &AppHandle<R>, configure: F) -> Option<PathBuf>
where
    R: Runtime,
    F: FnOnce(FileDialogBuilder<R>) -> FileDialogBuilder<R>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).pick_file(move |file| {
        let _ = tx.send(file.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}

pub async fn save_file<R, F>(app: &AppHandle<R>, configure: F) -> Option<PathBuf>
where
    R: Runtime,
    F: FnOnce(FileDialogBuilder<R>) -> FileDialogBuilder<R>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).save_file(move |file| {
        let _ = tx.send(file.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}

pub async fn pick_folder<R, F>(app: &AppHandle<R>, configure: F) -> Option<PathBuf>
where
    R: Runtime,
    F: FnOnce(FileDialogBuilder<R>) -> FileDialogBuilder<R>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).pick_folder(move |folder| {
        let _ = tx.send(folder.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}
