#[cfg(all(target_os = "linux", feature = "linux-static-blas"))]
extern crate openblas_src;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use napi::bindgen_prelude::{AsyncTask, Buffer, Either, Env, Error, Result, Task};
use napi_derive::napi;
use serde::Deserialize;
use serde_json::{Value, json};
use thesia_core::{
    AnalysisPatch, MultiTrackSession, SpectrogramTileRequest, TrackChannel, WaveformTileRequest,
};

#[cfg(all(any(windows, unix), target_arch = "x86_64", not(target_env = "musl")))]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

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
    RemoveTracks {
        track_ids: Vec<usize>,
    },
    ReloadTracks {
        track_ids: Vec<usize>,
    },
    UpdateUserSettings(AnalysisPatch),
    GetLimiterGainEnvelope {
        track_id: u32,
    },
    GetTrackSummary {
        track_id: u32,
    },
    GetAudioRenderMetadata {
        channels: Vec<TrackChannel>,
    },
    GetPlaybackChunk {
        track_id: u32,
        #[serde(rename = "startFrameIdx")]
        i_start_frame: usize,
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

impl Task for SessionTask {
    type Output = Either<Value, Vec<u8>>;
    type JsValue = Either<String, Buffer>;

    fn compute(&mut self) -> Result<Self::Output> {
        if self.closed.load(Ordering::Acquire) {
            return Err(Error::from_reason("Session closed"));
        }
        let session = &self.session;
        match &self.operation {
            Operation::AddTrack { track_id, path } => Ok(Either::A(json!(
                session
                    .add_track(*track_id as usize, path.clone(), || self
                        .closed
                        .load(Ordering::Acquire))
                    .map_err(js_error)?
            ))),
            Operation::RemoveTracks { track_ids } => {
                Ok(Either::A(json!(session.remove_tracks(track_ids))))
            }
            Operation::ReloadTracks { track_ids } => {
                Ok(Either::A(json!(session.reload_tracks(track_ids))))
            }
            Operation::UpdateUserSettings(patch) => {
                let effective = session
                    .analysis_settings()
                    .merged(patch.clone())
                    .map_err(js_error)?;
                session.apply_settings(&effective).map_err(js_error)?;
                Ok(Either::A(
                    json!({"settings":effective,"analysisBounds":session.analysis_bounds()}),
                ))
            }
            Operation::GetLimiterGainEnvelope { track_id } => Ok(Either::A(json!(
                session.limiter_gain_envelope(*track_id as usize)
            ))),
            Operation::GetTrackSummary { track_id } => {
                Ok(Either::A(json!(session.track_summary(*track_id as usize))))
            }
            Operation::GetAudioRenderMetadata { channels } => {
                Ok(Either::A(json!(session.audio_render_metadata(channels))))
            }
            &Operation::GetPlaybackChunk {
                track_id,
                i_start_frame,
            } => session
                .playback_chunk(track_id as usize, i_start_frame)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetWaveformTile(request) => session
                .waveform_tile(request)
                .map(Either::B)
                .map_err(js_error),
            &Operation::GetSpectrogramTile(request) => session
                .spectrogram_tile(request)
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
