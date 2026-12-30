use crate::MultiTrackSession;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackChannel {
    pub track_id: usize,
    #[serde(rename = "channelIdx")]
    pub i_channel: usize,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformTileRequest {
    #[serde(flatten)]
    pub source: TrackChannel,
    pub level: u32,
    #[serde(rename = "tileIdx")]
    pub i_tile: u32,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrogramTileRequest {
    #[serde(flatten)]
    pub source: TrackChannel,
    pub level_x: u32,
    pub level_y: u32,
    #[serde(rename = "tileXIdx")]
    pub i_tile_x: u32,
    #[serde(rename = "tileYIdx")]
    pub i_tile_y: u32,
}
#[derive(Serialize)]
#[allow(non_snake_case)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisBounds {
    #[serde(rename = "mindB")]
    pub min_dB: JsonNumber,
    #[serde(rename = "maxdB")]
    pub max_dB: JsonNumber,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackSummary {
    pub format: String,
    pub bit_depth: String,
    pub bitrate: String,
    #[serde(rename = "globalLUFS")]
    pub global_lufs: JsonNumber,
    pub guard_clip_stats: Vec<(isize, String)>,
}

#[derive(Deserialize)]
pub struct TrackInput {
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    pub track_id: usize,
    #[serde(rename = "numChannels")]
    pub n_channels: usize,
    pub sample_rate: u32,
    pub duration_sec: f64,
    pub audio_revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackListChange {
    pub analysis_changed: bool,
    pub added: Vec<TrackInfo>,
    pub updated: Vec<TrackInfo>,
    pub removed_ids: Vec<usize>,
    pub analysis_bounds: AnalysisBounds,
    #[serde(flatten)]
    pub reload: crate::ReloadResult,
    pub invalid_paths: Vec<String>,
}

impl MultiTrackSession {
    pub fn analysis_bounds(&self) -> AnalysisBounds {
        let analyzer = self.analyzer.read();
        AnalysisBounds {
            min_dB: analyzer.min_dB.into(),
            max_dB: analyzer.max_dB.into(),
        }
    }
    pub fn get_track_summary(&self, track_id: usize) -> Option<TrackSummary> {
        let tracks = self.tracks.read();
        let track = tracks.get(track_id)?;
        Some(TrackSummary {
            format: track.format_info.name.clone(),
            bit_depth: track.format_info.bit_depth.clone(),
            bitrate: track.format_info.bitrate.clone(),
            global_lufs: track.stats().global_lufs.into(),
            guard_clip_stats: track.format_guard_clip_stats(
                tracks.common_guard_clipping,
                |(i_ch, stat)| {
                    let text = stat.to_string();
                    (!text.is_empty()).then_some((i_ch, text))
                },
            ),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", content = "value")]
pub enum JsonNumber {
    Finite(f64),
    Infinity,
    NegInfinity,
    NaN,
}

impl From<f64> for JsonNumber {
    fn from(value: f64) -> Self {
        if value == f64::INFINITY {
            Self::Infinity
        } else if value == f64::NEG_INFINITY {
            Self::NegInfinity
        } else if value.is_nan() {
            Self::NaN
        } else {
            Self::Finite(value)
        }
    }
}

impl From<f32> for JsonNumber {
    fn from(value: f32) -> Self {
        Self::from(value as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_contracts() {
        let request = json!({"trackId":7,"channelIdx":1,"level":2,"tileIdx":3});
        let tile: WaveformTileRequest = serde_json::from_value(request.clone()).unwrap();
        assert_eq!(json!(tile), request);
        assert!(serde_json::from_value::<WaveformTileRequest>(json!({"trackId":0})).is_err());
        assert_eq!(
            json!(MultiTrackSession::new().analysis_bounds()),
            json!({"mindB":{"type":"Infinity"},"maxdB":{"type":"NegInfinity"}})
        );
    }

    use serde_json::json;

    #[test]
    fn json_number_serializes_non_finite_f32_and_f64_values() {
        assert_eq!(
            serde_json::to_value(JsonNumber::from(f32::NEG_INFINITY)).unwrap(),
            json!({ "type": "NegInfinity" })
        );
        assert_eq!(
            serde_json::to_value(JsonNumber::from(f64::INFINITY)).unwrap(),
            json!({ "type": "Infinity" })
        );
        assert_eq!(
            serde_json::to_value(JsonNumber::from(f64::NAN)).unwrap(),
            json!({ "type": "NaN" })
        );
    }
}
