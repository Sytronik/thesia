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

#[tauri::command]
async fn add_tracks(track_ids: Vec<u32>, paths: Vec<String>) -> Vec<u32> {
    assert!(!track_ids.is_empty() && track_ids.len() == paths.len());

    spawn_write_lock_task(move || {
        let added_ids =
            SESSION.add_tracks(track_ids.into_iter().map(|x| x as usize).collect(), paths);
        added_ids.iter().map(|&x| x as u32).collect()
    })
    .await
}

#[tauri::command]
async fn reload_tracks(track_ids: Vec<u32>) -> Vec<u32> {
    assert!(!track_ids.is_empty());

    spawn_write_lock_task(move || {
        let track_ids: Vec<_> = track_ids.into_iter().map(|x| x as usize).collect();
        let (reloaded_ids, no_err_ids) = SESSION.tracks.write().reload_tracks(&track_ids);
        let tracklist = SESSION.tracks.read();
        SESSION
            .analyzer
            .write()
            .reload_tracks(&tracklist, &reloaded_ids);
        if !reloaded_ids.is_empty() {
            SESSION.tiles.write().invalidate_all();
        }
        no_err_ids.into_iter().map(|x| x as u32).collect()
    })
    .await
}

#[tauri::command]
async fn remove_tracks(track_ids: Vec<u32>) {
    assert!(!track_ids.is_empty());

    let track_ids: Vec<_> = track_ids.into_iter().map(|x| x as usize).collect();
    spawn_write_lock_task(move || SESSION.remove_tracks(&track_ids)).await;
}

#[tauri::command]
async fn apply_track_list_changes() -> Vec<String> {
    let (id_ch_tuples, sr) = spawn_write_lock_task(|| SESSION.apply_changes()).await;
    let id_ch_strs = id_ch_tuples
        .iter()
        .map(|&(id, ch)| format_id_ch(id, ch))
        .collect();
    player::send(PlayerCommand::SetSr(sr)).await;
    id_ch_strs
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
fn get_audio_render_metadata(id_ch_str: String) -> tauri::Result<Option<AudioRenderMetadata>> {
    Ok(SESSION.get_audio_render_metadata(parse_id_ch_str(&id_ch_str)?)?)
}

#[tauri::command]
fn get_waveform_tile(id_ch_str: String, level: u32, tile_index: u32) -> tauri::Result<Response> {
    Ok(Response::new(SESSION.get_waveform_tile(
        parse_id_ch_str(&id_ch_str)?,
        level,
        tile_index,
    )?))
}

#[tauri::command]
fn get_spectrogram_tile(
    id_ch_str: String,
    level_x: u32,
    level_y: u32,
    tile_x: u32,
    tile_y: u32,
) -> tauri::Result<Response> {
    Ok(Response::new(SESSION.get_spectrogram_tile(
        parse_id_ch_str(&id_ch_str)?,
        level_x,
        level_y,
        tile_x,
        tile_y,
    )?))
}

#[tauri::command]
fn find_id_by_path(path: String) -> i32 {
    SESSION
        .tracks
        .read()
        .find_id_by_path(&path)
        .map_or(-1, |id| id as i32)
}

#[tauri::command]
async fn get_limiter_gain(track_id: u32) -> Option<Vec<f32>> {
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
fn get_max_track_hz() -> f64 {
    SESSION.analyzer.read().max_sr as f64 / 2.
}

#[tauri::command]
fn get_longest_track_length_sec() -> f64 {
    SESSION.tracks.read().max_sec
}

#[tauri::command]
fn get_channel_counts(track_id: u32) -> u32 {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(0, |track| track.n_ch() as u32)
}

#[tauri::command]
fn get_length_sec(track_id: u32) -> f64 {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(0., |track| track.sec())
}

#[tauri::command]
fn get_sample_rate(track_id: u32) -> u32 {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(0, |track| track.sr())
}

#[tauri::command]
fn get_format_info(track_id: u32) -> AudioFormatInfo {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or_else(Default::default, |track| track.format_info.clone())
}

#[tauri::command]
fn get_global_lufs(track_id: u32) -> JsonNumber {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(f64::NEG_INFINITY, |track| track.stats().global_lufs)
        .into()
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_rms_dB(track_id: u32) -> JsonNumber {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(f32::NEG_INFINITY, |track| track.stats().rms_dB)
        .into()
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_max_peak_dB(track_id: u32) -> JsonNumber {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or(f32::NEG_INFINITY, |track| track.stats().max_peak_dB)
        .into()
}

#[tauri::command]
async fn get_guard_clip_stats(track_id: u32) -> serde_json::Value {
    let tracklist = SESSION.tracks.read();
    let mode = tracklist.common_guard_clipping;
    let prefix = mode.to_string();
    match tracklist.get(track_id as usize) {
        Some(track) => {
            let format_ch_stat = move |(ch, stat): (isize, &GuardClippingStats)| {
                let stat_str = stat.to_string();
                (!stat_str.is_empty()).then_some((ch, format!("{} by {}", prefix, stat_str)))
            };
            let vec = track.format_guard_clip_stats(mode, format_ch_stat);
            json!(vec)
        }
        None => json!([]),
    }
}

#[tauri::command]
fn get_path(track_id: u32) -> String {
    SESSION
        .tracks
        .read()
        .get(track_id as usize)
        .map_or_else(String::new, |track| track.path_string())
}

#[tauri::command]
fn get_file_name(track_id: u32) -> String {
    SESSION.tracks.read().filename(track_id as usize).to_owned()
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
            apply_track_list_changes,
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
            find_id_by_path,
            get_limiter_gain,
            get_max_dB,
            get_min_dB,
            get_max_track_hz,
            get_longest_track_length_sec,
            get_channel_counts,
            get_length_sec,
            get_sample_rate,
            get_format_info,
            get_global_lufs,
            get_rms_dB,
            get_max_peak_dB,
            get_guard_clip_stats,
            get_path,
            get_file_name,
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
