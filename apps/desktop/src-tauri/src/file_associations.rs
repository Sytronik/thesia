use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager};
#[cfg(target_os = "macos")]
use tauri_plugin_deep_link::DeepLinkExt;

#[cfg(any(test, windows, target_os = "linux"))]
fn parse_args(args: impl IntoIterator<Item = String>) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(PathBuf::from)
        .collect()
}

#[cfg(any(windows, target_os = "linux"))]
pub(super) fn open_args(app: &AppHandle, args: Vec<String>) {
    open_files(app, parse_args(args), true);
}

pub(super) fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(any(windows, target_os = "linux"))]
    let files = parse_args(std::env::args());

    #[cfg(target_os = "macos")]
    let files = app
        .deep_link()
        .get_current()?
        .unwrap_or_default()
        .into_iter()
        .filter_map(|url| url.to_file_path().ok())
        .collect::<Vec<_>>();

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    {
        #[cfg(debug_assertions)]
        let files = if files.is_empty() {
            vec![crate::project_root().join("samples/stereo/sample_48k.wav")]
        } else {
            files
        };
        open_files(app, files, false);
    }

    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        app.deep_link().on_open_url(move |event| {
            let files = event
                .urls()
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .collect();
            open_files(&handle, files, true);
        });
    }
    Ok(())
}

fn open_files(app: &AppHandle, files: Vec<PathBuf>, by_event: bool) {
    if files.is_empty() {
        return;
    }
    let scope = app.asset_protocol_scope();
    for file in &files {
        let _ = scope.allow_file(file);
    }

    let window = app.get_webview_window("main").unwrap();
    if by_event {
        let _ = window.emit("open-files", files.as_slice());
    } else {
        let files = files
            .iter()
            .map(|f| {
                let file = f.to_string_lossy().replace('\\', "\\\\"); // escape backslash
                format!("\"{file}\"",) // wrap in quotes for JS array
            })
            .collect::<Vec<_>>()
            .join(",");

        let _ = window.eval(format!("window.openedFiles=[{files}]"));
    }
}

#[cfg(test)]
mod argument_tests {
    use super::*;

    #[test]
    fn preserve_path_order_and_skip_program_and_flags() {
        let args = ["thesia", "-x", "a b.wav", "--", "a.wav", "a.wav"];
        assert_eq!(
            parse_args(args.map(str::to_owned)),
            ["a b.wav", "a.wav", "a.wav"].map(PathBuf::from)
        );
        assert!(parse_args(["thesia".to_owned()]).is_empty());
    }
}
