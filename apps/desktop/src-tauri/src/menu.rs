mod builders;
mod dispatch;

pub use builders::build;
pub use dispatch::handle_menu_event;

use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::anyhow;
#[cfg(target_os = "macos")]
use tauri::menu::PredefinedMenuItem;
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime, Wry};

pub mod ids {
    pub const FILE: &str = "file-menu";

    #[cfg(target_os = "macos")]
    pub const EDIT: &str = "edit-menu";

    pub const VIEW: &str = "view-menu";
    pub const TRACKS: &str = "tracks-menu";
    pub const PLAY_MENU: &str = "play-menu";

    #[cfg(target_os = "macos")]
    pub const WINDOW: &str = "window-menu";

    pub const HELP: &str = "help-menu";

    pub const OPEN_AUDIO_TRACKS: &str = "open-audio-tracks";

    pub const EDIT_DELETE: &str = "edit-delete";

    pub const FREQ_ZOOM_IN: &str = "freq-zoom-in";
    pub const FREQ_ZOOM_OUT: &str = "freq-zoom-out";
    pub const TIME_ZOOM_IN: &str = "time-zoom-in";
    pub const TIME_ZOOM_OUT: &str = "time-zoom-out";

    pub const RELOAD: &str = "reload";
    pub const TOGGLE_DEVTOOLS: &str = "toggle-devtools";

    pub const REMOVE_SELECTED_TRACKS: &str = "remove-selected-tracks";
    pub const SELECT_ALL_TRACKS: &str = "select-all-tracks";

    pub const TOGGLE_PLAY: &str = "toggle-play";
    pub const REWIND: &str = "rewind";
    pub const FAST_FORWARD: &str = "fast-forward";
    pub const REWIND_BIG: &str = "rewind-big";
    pub const FAST_FORWARD_BIG: &str = "fast-forward-big";
    pub const REWIND_TO_FRONT: &str = "rewind-to-front";

    pub const HELP_LEARN_MORE: &str = "help-learn-more";
    pub const HELP_SEARCH_ISSUES: &str = "help-search-issues";

    pub const EDIT_AMP_RANGE: &str = "edit-amp-range";
    pub const EDIT_FREQ_UPPER_LIMIT: &str = "edit-freq-upper-limit";
    pub const EDIT_FREQ_LOWER_LIMIT: &str = "edit-freq-lower-limit";
    pub const RESET_AXIS_RANGE: &str = "reset-axis-range";
}

pub mod labels {
    pub const PLAY: &str = "Play (Space)";
    pub const PAUSE: &str = "Pause (Space)";
    pub const REMOVE_SELECTED_TRACKS: &str = "Remove Selected Tracks";
    pub const SELECT_ALL_TRACKS: &str = "Select All Tracks";
}

const AXIS_MENU_ITEM_IDS: &[&str] = &[
    ids::FREQ_ZOOM_IN,
    ids::FREQ_ZOOM_OUT,
    ids::TIME_ZOOM_IN,
    ids::TIME_ZOOM_OUT,
];

pub fn init(app: &AppHandle<Wry>) -> tauri::Result<()> {
    let controller = MenuController::new(app)?;
    app.manage(controller);
    Ok(())
}

pub struct MenuController<R: Runtime> {
    #[cfg(target_os = "macos")]
    edit_menu: Submenu<R>,
    #[cfg(target_os = "macos")]
    select_all: PredefinedMenuItem<R>,
    #[cfg(target_os = "macos")]
    tracks_menu: Submenu<R>,
    #[cfg(target_os = "macos")]
    select_all_tracks: MenuItem<R>,
    axis_items: Vec<MenuItem<R>>,
    remove_selected_tracks: MenuItem<R>,
    play_items: Vec<MenuItem<R>>,
    toggle_play_item: MenuItem<R>,
    toggle_play_enabled: AtomicBool,
    play_menu_enabled: AtomicBool,
    is_playing: AtomicBool,
}

impl<R: Runtime> MenuController<R> {
    fn new(app: &AppHandle<R>) -> tauri::Result<Self> {
        let menu = app
            .menu()
            .ok_or_else(|| tauri::Error::Anyhow(anyhow!("application menu not initialized")))?;

        #[cfg(target_os = "macos")]
        let edit_menu = find_submenu(&menu, ids::EDIT)?;
        let axis_menu = find_submenu(&menu, ids::VIEW)?;
        let tracks_menu = find_submenu(&menu, ids::TRACKS)?;
        let play_menu = find_submenu(&menu, ids::PLAY_MENU)?;

        #[cfg(target_os = "macos")]
        // Create select_all PredefinedMenuItem for dynamic add/remove
        let select_all = PredefinedMenuItem::select_all(app, None)?;

        let mut axis_items = Vec::new();
        for id in AXIS_MENU_ITEM_IDS {
            axis_items.push(find_menu_item(&axis_menu, id)?);
        }

        let remove_selected_tracks = find_menu_item(&tracks_menu, ids::REMOVE_SELECTED_TRACKS)?;
        #[cfg(target_os = "macos")]
        let select_all_tracks = find_menu_item(&tracks_menu, ids::SELECT_ALL_TRACKS)?;

        let toggle_play_item = find_menu_item(&play_menu, ids::TOGGLE_PLAY)?;
        let play_items = collect_menu_items(&play_menu)?;

        Ok(Self {
            #[cfg(target_os = "macos")]
            edit_menu,
            #[cfg(target_os = "macos")]
            select_all,
            #[cfg(target_os = "macos")]
            tracks_menu,
            #[cfg(target_os = "macos")]
            select_all_tracks,
            axis_items,
            remove_selected_tracks,
            play_items,
            toggle_play_item,
            toggle_play_enabled: AtomicBool::new(false),
            play_menu_enabled: AtomicBool::new(false),
            is_playing: AtomicBool::new(false),
        })
    }

    #[cfg(target_os = "macos")]
    pub fn set_edit_menu_enabled(&self, enabled: bool) -> tauri::Result<()> {
        if enabled != self.edit_menu.is_enabled()? {
            self.edit_menu.set_enabled(enabled)?;
            if enabled {
                // Show select_all in edit menu, hide select_all_tracks in tracks menu
                self.edit_menu.append(&self.select_all)?;
                self.tracks_menu.remove(&self.select_all_tracks)?;
            } else {
                // Hide select_all from edit menu, show select_all_tracks in tracks menu
                let _ = self.edit_menu.remove(&self.select_all); // ignore error if not present
                self.tracks_menu.append(&self.select_all_tracks)?;
            }
        }
        Ok(())
    }

    pub fn set_axis_zoom_menu_enabled(&self, enabled: bool) -> tauri::Result<()> {
        for item in &self.axis_items {
            item.set_enabled(enabled)?;
        }
        Ok(())
    }

    pub fn set_remove_track_menu_enabled(&self, enabled: bool) -> tauri::Result<()> {
        self.remove_selected_tracks.set_enabled(enabled)
    }

    pub fn set_play_menu_enabled(&self, enabled: bool) -> tauri::Result<()> {
        self.play_menu_enabled.store(enabled, Ordering::SeqCst);
        for item in &self.play_items {
            let id = item.id();
            if id == ids::TOGGLE_PLAY {
                continue;
            }
            item.set_enabled(enabled)?;
        }
        self.apply_toggle_state()
    }

    pub fn set_toggle_play_menu_enabled(&self, enabled: bool) -> tauri::Result<()> {
        self.toggle_play_enabled.store(enabled, Ordering::SeqCst);
        self.apply_toggle_state()
    }

    pub fn show_play_menu(&self) -> tauri::Result<()> {
        self.is_playing.store(false, Ordering::SeqCst);
        self.apply_toggle_state()
    }

    pub fn show_pause_menu(&self) -> tauri::Result<()> {
        self.is_playing.store(true, Ordering::SeqCst);
        self.apply_toggle_state()
    }

    fn apply_toggle_state(&self) -> tauri::Result<()> {
        if !self.play_menu_enabled.load(Ordering::SeqCst) {
            self.toggle_play_item.set_enabled(false)?;
            self.toggle_play_item.set_text(labels::PLAY)?;
            return Ok(());
        }

        if self.toggle_play_enabled.load(Ordering::SeqCst) {
            if self.is_playing.load(Ordering::SeqCst) {
                self.toggle_play_item.set_enabled(true)?;
                self.toggle_play_item.set_text(labels::PAUSE)?;
            } else {
                self.toggle_play_item.set_enabled(true)?;
                self.toggle_play_item.set_text(labels::PLAY)?;
            }
        } else {
            self.toggle_play_item.set_enabled(false)?;
        }

        Ok(())
    }
}

fn find_submenu<R: Runtime>(menu: &Menu<R>, id: &str) -> tauri::Result<Submenu<R>> {
    menu.items()? // Result<Vec<MenuItemKind>>
        .into_iter()
        .find_map(|item| {
            if item.id() == id {
                item.as_submenu().cloned()
            } else {
                None
            }
        })
        .ok_or_else(|| tauri::Error::Anyhow(anyhow!("submenu `{id}` not found")))
}

fn find_menu_item<R: Runtime>(submenu: &Submenu<R>, id: &str) -> tauri::Result<MenuItem<R>> {
    submenu
        .items()?
        .into_iter()
        .find_map(|item| {
            if item.id() == id {
                item.as_menuitem().cloned()
            } else {
                None
            }
        })
        .ok_or_else(|| tauri::Error::Anyhow(anyhow!("menu item `{id}` not found")))
}

fn collect_menu_items<R: Runtime>(submenu: &Submenu<R>) -> tauri::Result<Vec<MenuItem<R>>> {
    Ok(submenu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_menuitem().cloned())
        .collect())
}

#[tauri::command]
pub fn enable_edit_menu(_controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        _controller
            .set_edit_menu_enabled(true)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[tauri::command]
pub fn disable_edit_menu(_controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        _controller
            .set_edit_menu_enabled(false)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[tauri::command]
pub fn enable_axis_zoom_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller
        .set_axis_zoom_menu_enabled(true)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn disable_axis_zoom_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller
        .set_axis_zoom_menu_enabled(false)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn enable_remove_track_menu(
    controller: tauri::State<MenuController<Wry>>,
) -> Result<(), String> {
    controller
        .set_remove_track_menu_enabled(true)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn disable_remove_track_menu(
    controller: tauri::State<MenuController<Wry>>,
) -> Result<(), String> {
    controller
        .set_remove_track_menu_enabled(false)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn enable_play_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller
        .set_play_menu_enabled(true)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn disable_play_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller
        .set_play_menu_enabled(false)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn enable_toggle_play_menu(
    controller: tauri::State<MenuController<Wry>>,
) -> Result<(), String> {
    controller
        .set_toggle_play_menu_enabled(true)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn disable_toggle_play_menu(
    controller: tauri::State<MenuController<Wry>>,
) -> Result<(), String> {
    controller
        .set_toggle_play_menu_enabled(false)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn show_play_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller.show_play_menu().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn show_pause_menu(controller: tauri::State<MenuController<Wry>>) -> Result<(), String> {
    controller.show_pause_menu().map_err(|e| e.to_string())
}
