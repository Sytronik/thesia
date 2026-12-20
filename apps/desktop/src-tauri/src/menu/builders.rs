use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

use super::{ids, labels};
use crate::os::os_label;
use crate::player::{PLAY_BIG_JUMP_SEC, PLAY_JUMP_SEC};

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    #[cfg(target_os = "macos")]
    let app_menu = build_app_menu(app)?;

    let file_menu = build_file_menu(app)?;

    #[cfg(target_os = "macos")]
    let edit_menu = build_edit_menu(app)?;

    let view_menu = build_view_menu(app)?;
    let tracks_menu = build_tracks_menu(app)?;
    let play_menu = build_play_menu(app)?;

    #[cfg(target_os = "macos")]
    let window_menu = build_window_menu(app)?;

    let help_menu = build_help_menu(app)?;

    #[cfg(target_os = "macos")]
    let top_level: Vec<&dyn IsMenuItem<R>> = vec![
        &app_menu,
        &file_menu,
        &edit_menu,
        &view_menu,
        &tracks_menu,
        &play_menu,
        &window_menu,
        &help_menu,
    ];

    #[cfg(not(target_os = "macos"))]
    let top_level: Vec<&dyn IsMenuItem<R>> =
        vec![&file_menu, &view_menu, &tracks_menu, &play_menu, &help_menu];

    Menu::with_items(app, &top_level)
}

#[cfg(target_os = "macos")]
fn build_app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let about = PredefinedMenuItem::about(app, None, None)?;
    let services = PredefinedMenuItem::services(app, None)?;
    let hide = PredefinedMenuItem::hide(app, None)?;
    let hide_others = PredefinedMenuItem::hide_others(app, None)?;
    let show_all = PredefinedMenuItem::show_all(app, None)?;
    let quit = PredefinedMenuItem::quit(app, None)?;

    Submenu::with_items(
        app,
        app.package_info().name.clone(),
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &services,
            &PredefinedMenuItem::separator(app)?,
            &hide,
            &hide_others,
            &show_all,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )
}

fn build_file_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let open_audio_tracks = MenuItem::with_id(
        app,
        ids::OPEN_AUDIO_TRACKS,
        "Open Audio Tracks...",
        true,
        Some("CmdOrCtrl+O"),
    )?;

    let close_window = PredefinedMenuItem::close_window(app, None)?;
    let separator = PredefinedMenuItem::separator(app)?;

    Submenu::with_id_and_items(
        app,
        ids::FILE,
        "File",
        true,
        &[&open_audio_tracks, &separator, &close_window],
    )
}

#[cfg(target_os = "macos")]
fn build_edit_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let undo = PredefinedMenuItem::undo(app, None)?;
    let redo = PredefinedMenuItem::redo(app, None)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let cut = PredefinedMenuItem::cut(app, None)?;
    let copy = PredefinedMenuItem::copy(app, None)?;
    let paste = PredefinedMenuItem::paste(app, None)?;
    let delete = MenuItem::with_id(app, ids::EDIT_DELETE, "&Delete", true, None::<&str>)?;
    // select_all is added/removed dynamically by MenuController

    Submenu::with_id_and_items(
        app,
        ids::EDIT,
        "Edit",
        false,
        &[&undo, &redo, &separator, &cut, &copy, &paste, &delete],
    )
}

fn build_view_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let menu = Submenu::with_id(app, ids::VIEW, "View", true)?;

    let freq_zoom_in = MenuItem::with_id(
        app,
        ids::FREQ_ZOOM_IN,
        "Frequency Zoom In",
        false,
        Some("CmdOrCtrl+Down"),
    )?;
    menu.append(&freq_zoom_in)?;

    let freq_zoom_out = MenuItem::with_id(
        app,
        ids::FREQ_ZOOM_OUT,
        "Frequency Zoom Out",
        false,
        Some("CmdOrCtrl+Up"),
    )?;
    menu.append(&freq_zoom_out)?;

    let time_zoom_in = MenuItem::with_id(
        app,
        ids::TIME_ZOOM_IN,
        "Time Zoom In",
        false,
        Some("CmdOrCtrl+Right"),
    )?;
    menu.append(&time_zoom_in)?;

    let time_zoom_out = MenuItem::with_id(
        app,
        ids::TIME_ZOOM_OUT,
        "Time Zoom Out",
        false,
        Some("CmdOrCtrl+Left"),
    )?;
    menu.append(&time_zoom_out)?;

    menu.append(&PredefinedMenuItem::separator(app)?)?;

    if cfg!(debug_assertions) {
        let reload = MenuItem::with_id(app, ids::RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?;
        menu.append(&reload)?;

        // menu.append(&build_fullscreen_menu_item(app)?)?;

        let toggle_devtools = MenuItem::with_id(
            app,
            ids::TOGGLE_DEVTOOLS,
            "Toggle Developer Tools",
            true,
            Some(os_label("Alt+Command+I", "Ctrl+Shift+I")),
        )?;
        menu.append(&toggle_devtools)?;
    } /* else {
    menu.append(&build_fullscreen_menu_item(app)?)?;
    } */

    Ok(menu)
}

fn build_tracks_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let remove_selected_tracks = MenuItem::with_id(
        app,
        ids::REMOVE_SELECTED_TRACKS,
        labels::REMOVE_SELECTED_TRACKS,
        false,
        Some("Backspace"),
    )?;

    let select_all_tracks = MenuItem::with_id(
        app,
        ids::SELECT_ALL_TRACKS,
        labels::SELECT_ALL_TRACKS,
        true,
        Some("CmdOrCtrl+A"),
    )?;

    Submenu::with_id_and_items(
        app,
        ids::TRACKS,
        "Tracks",
        true,
        &[&remove_selected_tracks, &select_all_tracks],
    )
}

fn build_play_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    // Let the webview dispatch Space and Enter according to the focused control.
    let toggle_play = MenuItem::with_id(app, ids::TOGGLE_PLAY, labels::PLAY, false, None::<&str>)?;
    let rewind = MenuItem::with_id(
        app,
        ids::REWIND,
        format!("Rewind {:.0}s", PLAY_JUMP_SEC),
        false,
        Some(","),
    )?;
    let fast_forward = MenuItem::with_id(
        app,
        ids::FAST_FORWARD,
        format!("Fast Forward {:.0}s", PLAY_JUMP_SEC),
        false,
        Some("."),
    )?;
    let rewind_big = MenuItem::with_id(
        app,
        ids::REWIND_BIG,
        format!("Rewind {:.0}s", PLAY_BIG_JUMP_SEC),
        false,
        Some("Shift+,"),
    )?;
    let fast_forward_big = MenuItem::with_id(
        app,
        ids::FAST_FORWARD_BIG,
        format!("Fast Forward {:.0}s", PLAY_BIG_JUMP_SEC),
        false,
        Some("Shift+."),
    )?;
    let rewind_to_front = MenuItem::with_id(
        app,
        ids::REWIND_TO_FRONT,
        "Rewind to the Front (Enter)",
        false,
        None::<&str>,
    )?;

    Submenu::with_id_and_items(
        app,
        ids::PLAY_MENU,
        "Play",
        true,
        &[
            &toggle_play,
            &PredefinedMenuItem::separator(app)?,
            &rewind,
            &fast_forward,
            &rewind_big,
            &fast_forward_big,
            &PredefinedMenuItem::separator(app)?,
            &rewind_to_front,
        ],
    )
}

#[cfg(target_os = "macos")]
fn build_window_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let minimize = PredefinedMenuItem::minimize(app, None)?;
    let maximize = PredefinedMenuItem::maximize(app, None)?;
    let close = PredefinedMenuItem::close_window(app, None)?;

    Submenu::with_id_and_items(
        app,
        ids::WINDOW,
        "Window",
        true,
        &[
            &minimize,
            &maximize,
            &PredefinedMenuItem::separator(app)?,
            &close,
        ],
    )
}

fn build_help_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let learn_more = MenuItem::with_id(
        app,
        ids::HELP_LEARN_MORE,
        "Learn More...",
        true,
        None::<&str>,
    )?;
    let search_issues = MenuItem::with_id(
        app,
        ids::HELP_SEARCH_ISSUES,
        "Search Issues...",
        true,
        None::<&str>,
    )?;

    Submenu::with_id_and_items(app, ids::HELP, "Help", true, &[&learn_more, &search_issues])
}
