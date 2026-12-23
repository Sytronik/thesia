use crate::{
    GuardClippingMode, MultiTrackAnalyzer, MultiTrackSession, NormalizeTarget, SpecSetting,
};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpecPatch {
    #[serde(rename = "winMillisec")]
    pub win_ms: Option<f64>,
    pub t_overlap: Option<u32>,
    pub f_overlap: Option<u32>,
    pub freq_scale: Option<thesia_common::FreqScale>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[allow(non_snake_case)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisPatch {
    pub spec_setting: Option<SpecPatch>,
    pub dB_range: Option<f32>,
    pub common_normalize: Option<NormalizeTarget>,
    pub common_guard_clipping: Option<GuardClippingMode>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[allow(non_snake_case)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSettings {
    pub spec_setting: SpecSetting,
    pub dB_range: f32,
    pub common_normalize: NormalizeTarget,
    pub common_guard_clipping: GuardClippingMode,
}

impl AnalysisSettings {
    pub fn merged(&self, patch: AnalysisPatch) -> anyhow::Result<Self> {
        let mut next = self.clone();
        if let Some(spec) = patch.spec_setting {
            let setting = &mut next.spec_setting;
            setting.win_ms = spec.win_ms.unwrap_or(setting.win_ms);
            setting.t_overlap = spec.t_overlap.unwrap_or(setting.t_overlap);
            setting.f_overlap = spec.f_overlap.unwrap_or(setting.f_overlap);
            setting.freq_scale = spec.freq_scale.unwrap_or(setting.freq_scale);
        }
        next.dB_range = patch.dB_range.unwrap_or(next.dB_range);
        next.common_normalize = patch.common_normalize.unwrap_or(next.common_normalize);
        next.common_guard_clipping = patch
            .common_guard_clipping
            .unwrap_or(next.common_guard_clipping);
        next.validate()?;
        Ok(next)
    }
    fn validate(&self) -> anyhow::Result<()> {
        self.spec_setting.validate()?;
        MultiTrackAnalyzer::validate_dB_range(self.dB_range)?;
        use NormalizeTarget::*;
        if let LUFS(v) | RMSdB(v) | PeakdB(v) = self.common_normalize {
            anyhow::ensure!(
                v.is_finite() && v <= 0.,
                "Normalization target must be finite and at most 0 dB"
            );
        }
        Ok(())
    }
    pub fn audio_changed(&self, other: &Self) -> bool {
        self.common_normalize != other.common_normalize
            || self.common_guard_clipping != other.common_guard_clipping
    }
}

impl MultiTrackSession {
    pub fn analysis_settings(&self) -> AnalysisSettings {
        let tracks = self.tracks.read();
        let analyzer = self.analyzer.read();
        AnalysisSettings {
            spec_setting: analyzer.setting.clone(),
            dB_range: analyzer.dB_range,
            common_normalize: tracks.common_normalize,
            common_guard_clipping: tracks.common_guard_clipping,
        }
    }
    pub fn apply_settings(&self, next: &AnalysisSettings) -> anyhow::Result<()> {
        next.validate()?;
        // Keep display-only changes compatible with concurrent playback reads.
        let tracks = self.tracks.upgradable_read();
        if tracks.common_normalize != next.common_normalize
            || tracks.common_guard_clipping != next.common_guard_clipping
        {
            let mut tracks = parking_lot::RwLockUpgradableReadGuard::upgrade(tracks);
            tracks.set_common_audio_settings(next.common_normalize, next.common_guard_clipping);
            self.analyzer.write().configure(&tracks, next, true);
            self.tiles.write().invalidate_all();
        } else {
            let mut analyzer = self.analyzer.write();
            if analyzer.setting != next.spec_setting || analyzer.dB_range != next.dB_range {
                analyzer.configure(&tracks, next, false);
                self.tiles.write().invalidate_spectrogram();
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn partial_updates_preserve_defaults_and_validate_before_mutation() {
        let session = MultiTrackSession::new();
        let current = session.analysis_settings();
        let next=current.merged(serde_json::from_value(json!({"specSetting":{"tOverlap":8},"commonNormalize":{"type":"LUFS","target":0}})).unwrap()).unwrap();
        session.apply_settings(&next).unwrap();
        assert_eq!(session.analysis_settings().spec_setting.t_overlap, 8);
        assert_eq!(next.spec_setting.win_ms, current.spec_setting.win_ms);
        for patch in [
            json!({"specSetting":{"tOverlap":0}}),
            json!({"commonNormalize":{"type":"LUFS","target":1}}),
        ] {
            assert!(next.merged(serde_json::from_value(patch).unwrap()).is_err());
            assert!(session.analysis_settings() == next);
        }
    }
}
