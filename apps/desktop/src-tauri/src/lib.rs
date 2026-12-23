use std::path::PathBuf;
use std::sync::LazyLock;

use serde_json::json;
use tauri::{AppHandle, Manager, WindowEvent, ipc::Response};

mod context_menu;
mod file_associations;
mod interface;
mod menu;
mod os;
mod player;
mod settings;

use interface::*;
use player::PlayerCommand;
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};
use thesia_core::*;

#[cfg(all(
    any(windows, unix),
    target_arch = "x86_64",
    not(target_env = "musl"),
    not(debug_assertions)
))]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

static SESSION: LazyLock<MultiTrackSession> = LazyLock::new(MultiTrackSession::new);

#[tauri::command]
fn is_dev() -> bool {
    tauri::is_dev()
}

#[tauri::command]
fn init(app: AppHandle, colormap_rgba: Vec<u8>) -> tauri::Result<ConstsAndUserSettings> {
    let user_settings = settings::read(&app)?;

    #[allow(non_snake_case)]
    let dB_range = user_settings.dB_range.map(|value| value as f32);

    #[allow(non_snake_case)]
    if let Some(dB_range) = dB_range {
        MultiTrackAnalyzer::validate_dB_range(dB_range).map_err(tauri::Error::Anyhow)?;
    }
    let user_settings = {
        let mut tracklist = SESSION.tracks.write();
        let mut analyzer = SESSION.analyzer.write();
        if !tracklist.is_empty() {
            *tracklist = TrackList::new();
            *analyzer = MultiTrackAnalyzer::new();
        }
        analyzer.set_colormap_length(&tracklist, (colormap_rgba.len() / 4) as u32);
        if let Some(setting) = &user_settings.spec_setting {
            analyzer
                .set_setting(&tracklist, setting)
                .map_err(tauri::Error::Anyhow)?;
        }

        #[allow(non_snake_case)]
        if let Some(dB_range) = dB_range {
            analyzer
                .set_dB_range(&tracklist, dB_range)
                .map_err(tauri::Error::Anyhow)?;
        }

        if let Some(mode) = &user_settings.common_guard_clipping {
            tracklist.set_common_guard_clipping(*mode);
        }
        if let Some(target) = &user_settings.common_normalize {
            tracklist.set_common_normalize(*target);
        }
        UserSettings {
            spec_setting: analyzer.setting.clone(),
            blend: user_settings.blend.unwrap_or(0.5),
            dB_range: analyzer.dB_range as f64,
            common_guard_clipping: tracklist.common_guard_clipping,
            common_normalize: serde_json::to_value(tracklist.common_normalize).unwrap(),
        }
    };
    {
        let mut cache = SESSION.tiles.write();
        cache.invalidate_all();
        cache.set_colormap(colormap_rgba);
    }
    SESSION
        .spec_setting
        .write()
        .clone_from(&user_settings.spec_setting);

    let settings_json = json!(user_settings);
    settings::write(&app, settings_json, false)?;

    player::spawn_task(app);
    Ok(ConstsAndUserSettings {
        constants: Default::default(),
        user_settings,
    })
}

#[tauri::command]
async fn set_user_settings(app: AppHandle, settings: serde_json::Value) -> tauri::Result<()> {
    settings::write(&app, settings, true)
}

#[tauri::command]
async fn get_open_files_dialog_path(app: AppHandle) -> String {
    settings::dialog_path(&app)
}

#[tauri::command]
async fn set_open_files_dialog_path(app: AppHandle, path: String) {
    settings::set_dialog_path(&app, path);
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopChange {
    #[serde(flatten)]
    change: TrackListChange,
    display_names: std::collections::HashMap<usize, String>,
}

fn playback_changed_ids(change: &TrackListChange) -> Vec<usize> {
    // The player may still hold samples for an ID reused after removal.
    change
        .added
        .iter()
        .chain(&change.updated)
        .map(|track| track.track_id)
        .collect()
}

async fn mutate_tracks(job: impl FnOnce() -> TrackListChange + Send + 'static) -> DesktopChange {
    spawn_write_lock_task(move || {
        let change = job();
        let tracks = SESSION.tracks.read();
        let names_changed = !change.added.is_empty() || !change.removed_ids.is_empty();
        let display_names = if names_changed {
            tracks
                .all_ids()
                .into_iter()
                .map(|id| (id, tracks.filename(id).to_owned()))
                .collect()
        } else {
            Default::default()
        };
        let rate = tracks.max_sr();
        drop(tracks);
        if names_changed || !change.updated.is_empty() {
            player::send_from_worker(PlayerCommand::TracksChanged {
                sample_rate: rate,
                changed_ids: playback_changed_ids(&change),
            });
        }
        DesktopChange {
            change,
            display_names,
        }
    })
    .await
}

#[tauri::command]
async fn add_tracks(inputs: Vec<TrackInput>) -> DesktopChange {
    mutate_tracks(move || SESSION.import_tracks(inputs)).await
}
#[tauri::command]
async fn reload_tracks(track_ids: Vec<usize>) -> DesktopChange {
    mutate_tracks(move || SESSION.reload_tracks(&track_ids)).await
}
#[tauri::command]
async fn remove_tracks(track_ids: Vec<usize>) -> DesktopChange {
    mutate_tracks(move || SESSION.remove_tracks(&track_ids)).await
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_dB_range() -> f64 {
    SESSION.analyzer.read().dB_range as f64
}

#[tauri::command]
#[allow(non_snake_case)]
async fn set_dB_range(dB_range: f64) -> tauri::Result<()> {
    spawn_write_lock_task(move || {
        let tracklist = SESSION.tracks.read();
        SESSION
            .analyzer
            .write()
            .set_dB_range(&tracklist, dB_range as f32)
    })
    .await
    .map_err(tauri::Error::Anyhow)?;
    SESSION.tiles.write().invalidate_spectrogram();
    Ok(())
}

#[tauri::command]
fn get_spec_setting() -> SpecSetting {
    SESSION.spec_setting.read().clone()
}

#[tauri::command]
async fn set_spec_setting(spec_setting: SpecSetting) -> tauri::Result<()> {
    spec_setting.validate().map_err(tauri::Error::Anyhow)?;
    SESSION.spec_setting.write().clone_from(&spec_setting);
    spawn_write_lock_task(move || {
        let tracklist = SESSION.tracks.read();
        SESSION
            .analyzer
            .write()
            .set_setting(&tracklist, &spec_setting)
    })
    .await
    .map_err(tauri::Error::Anyhow)?;
    SESSION.tiles.write().invalidate_spectrogram();
    Ok(())
}

#[tauri::command]
fn get_common_guard_clipping() -> GuardClippingMode {
    SESSION.tracks.read().common_guard_clipping
}

#[tauri::command]
async fn set_common_guard_clipping(mode: GuardClippingMode) {
    spawn_write_lock_task(move || {
        SESSION.tracks.write().set_common_guard_clipping(mode);
        let tracklist = SESSION.tracks.read();
        SESSION.analyzer.write().update_all_specs_imgs(&tracklist);
    })
    .await;
    SESSION.tiles.write().invalidate_all();
    _refresh_track_player().await;
}

#[tauri::command]
fn get_common_normalize() -> NormalizeTarget {
    SESSION.tracks.read().common_normalize
}

#[tauri::command]
async fn set_common_normalize(target: NormalizeTarget) {
    spawn_write_lock_task(move || {
        SESSION.tracks.write().set_common_normalize(target);
        let tracklist = SESSION.tracks.read();
        SESSION.analyzer.write().update_all_specs_imgs(&tracklist);
    })
    .await;
    SESSION.tiles.write().invalidate_all();
    _refresh_track_player().await;
}

#[tauri::command]
fn get_audio_render_metadata(request: TrackChannel) -> tauri::Result<Option<AudioRenderMetadata>> {
    Ok(SESSION.get_audio_render_metadata(request)?)
}

#[tauri::command]
fn get_waveform_tile(request: WaveformTileRequest) -> tauri::Result<Response> {
    Ok(Response::new(SESSION.get_waveform_tile(request)?))
}

#[tauri::command]
fn get_spectrogram_tile(request: SpectrogramTileRequest) -> tauri::Result<Response> {
    Ok(Response::new(SESSION.get_spectrogram_tile(request)?))
}

#[tauri::command]
async fn get_limiter_gain_envelope(track_id: u32) -> Option<Vec<f32>> {
    let tracklist = SESSION.tracks.read();
    tracklist
        .get(track_id as usize)
        .and_then(|track| track.guard_clipping_gain())
        .map(|gain| gain.to_owned().into_raw_vec_and_offset().0)
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_max_dB() -> JsonNumber {
    SESSION.analyzer.read().max_dB.into()
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_min_dB() -> JsonNumber {
    SESSION.analyzer.read().min_dB.into()
}

#[tauri::command]
fn get_track_summary(track_id: usize) -> Option<TrackSummary> {
    SESSION.get_track_summary(track_id)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn set_volume_dB(volume_dB: f64) {
    player::send(PlayerCommand::SetVolumedB(volume_dB)).await;
}

#[tauri::command]
async fn set_track_player(track_id: u32, sec: Option<f64>) {
    let track_id = track_id as usize;
    if SESSION.tracks.read().has(track_id) {
        player::send(PlayerCommand::SetTrack((Some(track_id), sec))).await;
    }
}

#[tauri::command]
async fn seek_player(sec: f64) {
    player::send(PlayerCommand::Seek(sec)).await;
}

#[tauri::command]
async fn pause_player() {
    player::send(PlayerCommand::Pause).await;
}

#[tauri::command]
async fn resume_player() {
    player::send(PlayerCommand::Resume).await;
}

#[inline]
async fn _refresh_track_player() {
    player::send(PlayerCommand::SetTrack((None, None))).await;
}

fn project_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    rayon::ThreadPoolBuilder::new()
        .num_threads(num_cpus::get_physical())
        .build_global()
        .unwrap();
    // console_subscriber::init();

    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let window = app.get_webview_window("main").expect("no main window");
            #[cfg(any(windows, target_os = "linux"))]
            file_associations::open_args(app.app_handle(), _args);
            let _ = window.set_focus();
        }));
    }

    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ))
                .build(),
        );
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_plugin_deep_link::init());
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .menu(menu::build)
        .on_menu_event(menu::handle_menu_event)
        .setup(|app| {
            let handle = app.handle().clone();
            menu::init(&handle)?;

            settings::setup(&handle)?;
            file_associations::setup(&handle)?;

            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.restore_state(StateFlags::all());
                #[cfg(debug_assertions)]
                {
                    window.open_devtools();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let _ = window.app_handle().save_window_state(StateFlags::all());
            }
        })
        .invoke_handler(tauri::generate_handler![
            is_dev,
            init,
            set_user_settings,
            get_open_files_dialog_path,
            set_open_files_dialog_path,
            add_tracks,
            reload_tracks,
            remove_tracks,
            get_dB_range,
            set_dB_range,
            get_spec_setting,
            set_spec_setting,
            get_common_guard_clipping,
            set_common_guard_clipping,
            get_common_normalize,
            set_common_normalize,
            get_audio_render_metadata,
            get_waveform_tile,
            get_spectrogram_tile,
            get_limiter_gain_envelope,
            get_max_dB,
            get_min_dB,
            get_track_summary,
            set_volume_dB,
            set_track_player,
            seek_player,
            pause_player,
            resume_player,
            menu::enable_edit_menu,
            menu::disable_edit_menu,
            menu::enable_axis_zoom_menu,
            menu::disable_axis_zoom_menu,
            menu::enable_remove_track_menu,
            menu::disable_remove_track_menu,
            menu::enable_play_menu,
            menu::disable_play_menu,
            menu::enable_toggle_play_menu,
            menu::disable_toggle_play_menu,
            menu::show_play_menu,
            menu::show_pause_menu,
            context_menu::show_edit_context_menu,
            context_menu::show_axis_context_menu,
            context_menu::show_track_context_menu,
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reused_track_id_refreshes_the_playback_buffer() {
        let session = MultiTrackSession::new();
        let input = |name: &str| TrackInput {
            path: format!("../../../samples/{name}.wav"),
        };
        session.import_tracks(vec![
            input("1kHz_100samples_sr8kHz"),
            input("1kHz_1sec_sr24kHz"),
        ]);
        assert_eq!(session.remove_tracks(&[1]).removed_ids, [1]);
        assert_eq!(session.remove_tracks(&[0]).removed_ids, [0]);

        let replacement = session.import_tracks(vec![input("sample_8k")]);
        assert!(replacement.reload.changed_ids.is_empty());
        assert_eq!(playback_changed_ids(&replacement), [0]);
    }
}
