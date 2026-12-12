#[cfg(all(target_os = "linux", feature = "linux-static-blas"))]
extern crate openblas_src;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use napi::bindgen_prelude::{AsyncTask, Buffer, Either, Env, Error, Result, Task};
use napi_derive::napi;
use serde::Deserialize;
use serde_json::{Value, json};
use thesia_core::{MultiTrackSession, SpecSetting};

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
    SetAnalysisConfig {
        spec_setting: SpecSetting,
        #[allow(non_snake_case)]
        dB_range: f32,
    },
    GetMetadata {
        id: u32,
        channel: u32,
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
            Operation::SetAnalysisConfig {
                spec_setting,
                dB_range,
            } => {
                if spec_setting.win_ms <= 0.0
                    || spec_setting.t_overlap == 0
                    || spec_setting.f_overlap == 0
                    || dB_range <= &0.0
                {
                    return Err(Error::from_reason("Invalid analysis config params."));
                }
                session.set_config(spec_setting, *dB_range);
                Ok(Either::A(Value::Null))
            }
            &Operation::GetMetadata { id, channel } => {
                let metadata = session
                    .get_audio_render_metadata((id as usize, channel as usize))
                    .map_err(js_error)?;
                Ok(Either::A(json!(metadata)))
            }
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
