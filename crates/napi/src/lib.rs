#[cfg(all(target_os = "linux", feature = "linux-static-blas"))]
extern crate openblas_src;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use napi::bindgen_prelude::{AsyncTask, Buffer, Either, Env, Error, Result, Task};
use napi_derive::napi;
use serde::Deserialize;
use serde_json::{Value, json};
use thesia_core::{
    GuardClippingMode, MultiTrackSession, NormalizeTarget, SpecSetting, SpectrogramTileRequest,
    TrackChannel, TrackList, WaveformTileRequest,
};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Operation {
    AddTrack {
        track_id: u32,
        path: String,
    },
    RemoveTrack {
        track_id: u32,
    },
    ReloadTrack {
        track_id: u32,
    },
    SetUserSettings {
        spec_setting: SpecSetting,
        #[allow(non_snake_case)]
        dB_range: f32,
        common_normalize: Option<NormalizeTarget>,
        common_guard_clipping: Option<GuardClippingMode>,
    },
    GetAnalysisBounds,
    GetLimiterGainEnvelope {
        track_id: u32,
    },
    GetTrackSummary {
        track_id: u32,
    },
    GetAudioRenderMetadata(TrackChannel),
    GetPlaybackChunk {
        track_id: u32,
        start_frame: usize,
    },
    GetWaveformTile(WaveformTileRequest),
    GetSpectrogramTile(SpectrogramTileRequest),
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

fn track_response(tracks: &TrackList, track_id: usize) -> Value {
    let track = &tracks[track_id];
    json!({
        "channels": track.n_ch(),
        "durationSec": track.sec(),
        "sampleRate": track.sr(),
    })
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
            Operation::AddTrack { track_id, path } => {
                let track_id = *track_id as usize;
                session
                    .add_track(track_id, path.clone(), || {
                        self.closed.load(Ordering::Acquire)
                    })
                    .map_err(js_error)?;
                if self.closed.load(Ordering::Acquire) {
                    return Err(Error::from_reason("Session closed"));
                }
                session.apply_changes();
                let tracks = session.tracks.read();
                Ok(Either::A(track_response(&tracks, track_id)))
            }
            Operation::RemoveTrack { track_id } => {
                session.remove_tracks(&[*track_id as usize]);
                session.apply_changes();
                Ok(Either::A(Value::Null))
            }
            Operation::ReloadTrack { track_id } => {
                let track_id = *track_id as usize;
                if !session.tracks.read().has(track_id) {
                    return Err(js_error("Track does not exist"));
                }
                let batch = session.reload_tracks(&[track_id]);
                if !batch.failed_ids.is_empty() {
                    return Err(js_error("Could not reload audio"));
                }
                if batch.changed_ids.is_empty() {
                    return Ok(Either::A(Value::Null));
                }
                session.apply_changes();
                let tracks = session.tracks.read();
                Ok(Either::A(track_response(&tracks, track_id)))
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
                session.set_common_audio_settings(*common_normalize, *common_guard_clipping);
                Ok(Either::A(Value::Null))
            }
            Operation::GetAnalysisBounds => Ok(Either::A(json!(session.analysis_bounds()))),
            Operation::GetLimiterGainEnvelope { track_id } => {
                let tracks = session.tracks.read();
                let gain = tracks
                    .get(*track_id as usize)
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
            Operation::GetTrackSummary { track_id } => Ok(Either::A(json!(
                session.get_track_summary(*track_id as usize)
            ))),
            &Operation::GetAudioRenderMetadata(request) => Ok(Either::A(json!(
                session
                    .get_audio_render_metadata(request)
                    .map_err(js_error)?
            ))),
            &Operation::GetPlaybackChunk {
                track_id,
                start_frame,
            } => session
                .get_playback_chunk(track_id as usize, start_frame)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetWaveformTile(request) => session
                .get_waveform_tile(request)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetSpectrogramTile(request) => session
                .get_spectrogram_tile(request)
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
