use serde::Serialize;
use tauri::menu::MenuEvent;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_plugin_opener::OpenerExt;

use super::ids;

pub fn handle_menu_event(app: &AppHandle<Wry>, event: MenuEvent) {
    let id = event.id().as_ref();
    match id {
        ids::OPEN_AUDIO_TRACKS
        | ids::EDIT_DELETE
        | ids::FREQ_ZOOM_IN
        | ids::FREQ_ZOOM_OUT
        | ids::TIME_ZOOM_IN
        | ids::TIME_ZOOM_OUT
        | ids::REMOVE_SELECTED_TRACKS
        | ids::SELECT_ALL_TRACKS
        | ids::TOGGLE_PLAY
        | ids::REWIND_TO_FRONT => emit_simple(app, id),

        ids::REWIND => emit_jump_event(app, JumpPlayerMode::Rewind),
        ids::FAST_FORWARD => emit_jump_event(app, JumpPlayerMode::FastForward),
        ids::REWIND_BIG => emit_jump_event(app, JumpPlayerMode::RewindBig),
        ids::FAST_FORWARD_BIG => emit_jump_event(app, JumpPlayerMode::FastForwardBig),

        ids::RELOAD => with_main_window(app, |window| {
            let _ = window.reload();
        }),

        ids::TOGGLE_DEVTOOLS => with_main_window(app, |_window| {
            #[cfg(debug_assertions)]
            {
                if _window.is_devtools_open() {
                    _window.close_devtools();
                } else {
                    _window.open_devtools();
                }
            }
        }),
        ids::HELP_LEARN_MORE => {
            let _ = app
                .opener()
                .open_url("https://github.com/Sytronik/thesia", None::<&str>);
        }

        ids::HELP_SEARCH_ISSUES => {
            let _ = app
                .opener()
                .open_url("https://github.com/Sytronik/thesia/issues", None::<&str>);
        }

        _ if id.starts_with(ids::EDIT_AMP_RANGE)
            || id.starts_with(ids::EDIT_FREQ_UPPER_LIMIT)
            || id.starts_with(ids::EDIT_FREQ_LOWER_LIMIT)
            || id.starts_with(ids::RESET_AXIS_RANGE) =>
        {
            emit_simple(app, id)
        }

        _ => log::warn!("unhandled menu event: {id}"),
    }
}

fn with_main_window<F: FnOnce(&WebviewWindow<Wry>)>(app: &AppHandle<Wry>, f: F) {
    if let Some(window) = app.get_webview_window("main") {
        f(&window);
    }
}

fn emit_simple(app: &AppHandle<Wry>, event: &str) {
    with_main_window(app, |window| {
        let _ = window.emit(event, ());
    });
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "kebab-case")]
enum JumpPlayerMode {
    FastForward,
    Rewind,
    FastForwardBig,
    RewindBig,
}

fn emit_jump_event(app: &AppHandle<Wry>, mode: JumpPlayerMode) {
    with_main_window(app, |window| {
        let _ = window.emit("jump-player", mode);
    });
}
