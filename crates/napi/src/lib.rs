#[cfg(all(target_os = "linux", feature = "linux-static-blas"))]
extern crate openblas_src;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use napi::bindgen_prelude::{AsyncTask, Buffer, Either, Env, Error, Result, Task};
use napi_derive::napi;
use serde::Deserialize;
use serde_json::{Value, json};
use thesia_core::{GuardClippingMode, MultiTrackSession, NormalizeTarget, SpecSetting};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Operation {
    AddTrack {
        id: u32,
        path: String,
    },
    RemoveTrack {
        id: u32,
    },
    ReloadTrack {
        id: u32,
    },
    SetUserSettings {
        spec_setting: SpecSetting,
        #[allow(non_snake_case)]
        dB_range: f32,
        common_normalize: Option<NormalizeTarget>,
        common_guard_clipping: Option<GuardClippingMode>,
    },
    GetAnalysisBounds,
    GetLimiterGain {
        id: u32,
    },
    GetTrackSummary {
        id: u32,
    },
    GetMetadata {
        id: u32,
        channel: u32,
    },
    GetPlaybackChunk {
        id: u32,
        start_frame: usize,
    },
    GetWaveform {
        id: u32,
        channel: u32,
        level: u32,
        tile_index: u32,
    },
    GetSpectrogram {
        id: u32,
        channel: u32,
        level_x: u32,
        level_y: u32,
        tile_x: u32,
        tile_y: u32,
    },
}

#[napi]
pub struct NapiSession {
    session: Option<Arc<MultiTrackSession>>,
    closed: Arc<AtomicBool>,
}

#[napi]
impl NapiSession {
    #[napi(constructor)]
    pub fn new(colormap: Buffer) -> Self {
        let session = MultiTrackSession::new();
        session
            .analyzer
            .write()
            .set_colormap_length(&session.tracks.read(), (colormap.len() / 4) as u32);
        session.tiles.write().set_colormap(colormap.to_vec());
        Self {
            session: Some(Arc::new(session)),
            closed: Arc::new(AtomicBool::new(false)),
        }
    }

    #[napi]
    pub fn execute(&self, operation: Value) -> Result<AsyncTask<SessionTask>> {
        Ok(AsyncTask::new(SessionTask {
            session: self
                .session
                .clone()
                .ok_or_else(|| Error::from_reason("Session closed"))?,
            closed: Arc::clone(&self.closed),
            operation: serde_json::from_value(operation).map_err(js_error)?,
        }))
    }

    #[napi]
    pub fn close(&mut self) {
        self.closed.store(true, Ordering::Release);
        self.session.take();
    }
}

pub struct SessionTask {
    session: Arc<MultiTrackSession>,
    closed: Arc<AtomicBool>,
    operation: Operation,
}

fn js_error(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

impl Task for SessionTask {
    type Output = Either<Value, Vec<u8>>;
    type JsValue = Either<String, Buffer>;

    fn compute(&mut self) -> Result<Self::Output> {
        if self.closed.load(Ordering::Acquire) {
            return Err(Error::from_reason("Session closed"));
        }
        let session = &self.session;
        match &self.operation {
            Operation::AddTrack { id, path } => {
                let id = *id as usize;
                session
                    .add_track(id, path.clone(), || self.closed.load(Ordering::Acquire))
                    .map_err(js_error)?;
                if self.closed.load(Ordering::Acquire) {
                    return Err(Error::from_reason("Session closed"));
                }
                session.apply_changes();
                let tracks = session.tracks.read();
                let track = &tracks[id];
                Ok(Either::A(json!({
                    "channels": track.n_ch(),
                    "duration": track.sec(),
                    "sampleRate": track.sr(),
                })))
            }
            Operation::RemoveTrack { id } => {
                session.remove_tracks(&[*id as usize]);
                session.apply_changes();
                Ok(Either::A(Value::Null))
            }
            Operation::ReloadTrack { id } => {
                let id = *id as usize;
                {
                    let mut tracks = session.tracks.write();
                    if !tracks.has(id) {
                        return Err(js_error("Track does not exist"));
                    }
                    let (changed, valid) = tracks.reload_tracks(&[id]);
                    if valid.is_empty() {
                        return Err(js_error("Could not reload audio"));
                    }
                    if !changed.is_empty() {
                        session.analyzer.write().reload_tracks(&tracks, &changed);
                        session.tiles.write().invalidate_all();
                    }
                }
                session.apply_changes();
                let tracks = session.tracks.read();
                let track = &tracks[id];
                Ok(Either::A(json!({
                    "channels": track.n_ch(),
                    "duration": track.sec(),
                    "sampleRate": track.sr(),
                })))
            }
            Operation::SetUserSettings {
                spec_setting,
                dB_range,
                common_normalize,
                common_guard_clipping,
            } => {
                session
                    .set_config(spec_setting, *dB_range)
                    .map_err(js_error)?;
                if common_normalize.is_some() || common_guard_clipping.is_some() {
                    let mut tracks = session.tracks.write();
                    if let Some(target) = common_normalize {
                        tracks.set_common_normalize(*target);
                    }
                    if let Some(mode) = common_guard_clipping {
                        tracks.set_common_guard_clipping(*mode);
                    }
                    session.analyzer.write().update_all_specs_imgs(&tracks);
                    session.tiles.write().invalidate_all();
                }
                Ok(Either::A(Value::Null))
            }
            Operation::GetAnalysisBounds => {
                let analyzer = session.analyzer.read();
                Ok(Either::A(json!({
                    "min": analyzer.min_dB.is_finite().then_some(analyzer.min_dB),
                    "max": analyzer.max_dB.is_finite().then_some(analyzer.max_dB),
                })))
            }
            Operation::GetLimiterGain { id } => {
                let tracks = session.tracks.read();
                let gain = tracks
                    .get(*id as usize)
                    .and_then(|track| track.guard_clipping_gain());
                let Some(gain) = gain else {
                    return Ok(Either::A(Value::Null));
                };
                let bins = gain.len().min(4096);
                let mut envelope = vec![1.0_f32; bins];
                for (index, value) in gain.iter().enumerate() {
                    let bin = index * bins / gain.len();
                    envelope[bin] = envelope[bin].min(*value);
                }
                Ok(Either::A(json!(envelope)))
            }
            Operation::GetTrackSummary { id } => {
                let tracks = session.tracks.read();
                let track = tracks
                    .get(*id as usize)
                    .ok_or_else(|| js_error("Track does not exist"))?;
                let mode = tracks.common_guard_clipping;
                let clipping = track.format_guard_clip_stats(mode, |(channel, stat)| {
                    let text = stat.to_string();
                    (!text.is_empty()).then_some((channel, text))
                });
                let loudness = track.stats().global_lufs;
                Ok(Either::A(json!({
                    "format": track.format_info.name,
                    "bitDepth": track.format_info.bit_depth,
                    "bitrate": track.format_info.bitrate,
                    "loudness": loudness.is_finite().then_some(loudness),
                    "clipping": clipping,
                })))
            }
            &Operation::GetMetadata { id, channel } => {
                let metadata = session
                    .get_audio_render_metadata((id as usize, channel as usize))
                    .map_err(js_error)?;
                Ok(Either::A(json!(metadata)))
            }
            &Operation::GetPlaybackChunk { id, start_frame } => session
                .get_playback_chunk(id as usize, start_frame)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetWaveform {
                id,
                channel,
                level,
                tile_index,
            } => session
                .get_waveform_tile((id as usize, channel as usize), level, tile_index)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetSpectrogram {
                id,
                channel,
                level_x,
                level_y,
                tile_x,
                tile_y,
            } => session
                .get_spectrogram_tile(
                    (id as usize, channel as usize),
                    level_x,
                    level_y,
                    tile_x,
                    tile_y,
                )
                .map(Either::B)
                .map_err(js_error),
        }
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        if self.closed.load(Ordering::Acquire) {
            return Err(Error::from_reason("Session closed"));
        }
        Ok(match output {
            Either::A(value) => Either::A(value.to_string()),
            Either::B(bytes) => Either::B(bytes.into()),
        })
    }
}
