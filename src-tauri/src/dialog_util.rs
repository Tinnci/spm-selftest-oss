use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, MessageDialogButtons, MessageDialogKind};

pub async fn confirm_warning(
    app: &AppHandle,
    title: Option<&str>,
    message: impl Into<String>,
) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .message(message.into())
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel);
    if let Some(title) = title {
        dialog = dialog.title(title);
    }
    dialog.show(move |confirmed| {
        let _ = tx.send(confirmed);
    });
    rx.await.unwrap_or(false)
}

pub async fn pick_file<F>(app: &AppHandle, configure: F) -> Option<PathBuf>
where
    F: FnOnce(FileDialogBuilder<tauri::Wry>) -> FileDialogBuilder<tauri::Wry>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).pick_file(move |file| {
        let _ = tx.send(file.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}

pub async fn save_file<F>(app: &AppHandle, configure: F) -> Option<PathBuf>
where
    F: FnOnce(FileDialogBuilder<tauri::Wry>) -> FileDialogBuilder<tauri::Wry>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).save_file(move |file| {
        let _ = tx.send(file.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}

pub async fn pick_folder<F>(app: &AppHandle, configure: F) -> Option<PathBuf>
where
    F: FnOnce(FileDialogBuilder<tauri::Wry>) -> FileDialogBuilder<tauri::Wry>,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    configure(app.dialog().file()).pick_folder(move |folder| {
        let _ = tx.send(folder.and_then(|path| path.into_path().ok()));
    });
    rx.await.ok().flatten()
}
