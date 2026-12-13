use parking_lot::RwLock;

use crate::{
    AudioRenderMetadata, IdCh, MultiTrackAnalyzer, RenderTileCache, SpecSetting, TrackList,
    encode_waveform_tile,
};

pub struct MultiTrackSession {
    pub tracks: RwLock<TrackList>,
    pub analyzer: RwLock<MultiTrackAnalyzer>,
    pub tiles: RwLock<RenderTileCache>,
    pub spec_setting: RwLock<SpecSetting>,
}

impl MultiTrackSession {
    pub fn new() -> Self {
        Self {
            tracks: RwLock::new(TrackList::new()),
            analyzer: RwLock::new(MultiTrackAnalyzer::new()),
            tiles: RwLock::new(RenderTileCache::default()),
            spec_setting: RwLock::new(SpecSetting::new()),
        }
    }

    pub fn add_tracks(&self, ids: Vec<usize>, paths: Vec<String>) -> Vec<usize> {
        let mut tracks = self.tracks.write();
        let added = tracks.add_tracks(ids, paths);
        self.analyzer.write().add_tracks(&tracks, &added);
        self.tiles.write().invalidate_all();
        added
    }

    pub fn add_track(
        &self,
        id: usize,
        path: String,
        cancelled: impl Fn() -> bool,
    ) -> anyhow::Result<()> {
        let mut tracks = self.tracks.write();
        tracks.add_track(id, path, &cancelled)?;
        anyhow::ensure!(!cancelled(), "Audio import cancelled");
        self.analyzer.write().add_tracks(&tracks, &[id]);
        self.tiles.write().invalidate_all();
        Ok(())
    }

    #[allow(non_snake_case)]
    pub fn set_config(&self, spec_setting: &SpecSetting, dB_range: f32) -> anyhow::Result<()> {
        MultiTrackAnalyzer::validate_dB_range(dB_range)?;
        let tracks = self.tracks.read();
        let mut analyzer = self.analyzer.write();
        if analyzer.setting != *spec_setting {
            analyzer.set_setting(&tracks, spec_setting)?;
        }
        if analyzer.dB_range != dB_range {
            analyzer.set_dB_range(&tracks, dB_range)?;
        }
        self.spec_setting.write().clone_from(spec_setting);
        self.tiles.write().invalidate_spectrogram();
        Ok(())
    }

    pub fn remove_tracks(&self, ids: &[usize]) {
        let mut tracks = self.tracks.write();
        let removed = tracks.remove_tracks(ids);
        self.analyzer.write().remove_tracks(&tracks, &removed);
        self.tiles.write().invalidate_all();
    }

    pub fn apply_changes(&self) -> (Vec<IdCh>, u32) {
        let tracks = self.tracks.read();
        let mut analyzer = self.analyzer.write();
        let (updated, sample_rate) = analyzer.apply_track_list_changes(&tracks);
        let channels = tracks.id_ch_tuples_from(&updated.into_iter().collect::<Vec<_>>());
        if !channels.is_empty() {
            self.tiles.write().invalidate_spectrogram();
        }
        (channels, sample_rate)
    }

    pub fn get_audio_render_metadata(
        &self,
        (id, ch): IdCh,
    ) -> anyhow::Result<Option<AudioRenderMetadata>> {
        let tracklist = self.tracks.read();
        let Some(track) = tracklist.get(id).filter(|track| ch < track.n_ch()) else {
            return Ok(None);
        };
        let (wav, is_clipped) = track.channel_for_drawing(ch);
        let analyzer = self.analyzer.read();
        let spectrogram_shape = analyzer
            .get_spectrogram((id, ch))
            .map(|spectrogram| (spectrogram.shape()[0], spectrogram.shape()[1]));
        Ok(Some(self.tiles.read().metadata(
            wav.as_slice().unwrap(),
            track.sr(),
            track.sec(),
            is_clipped,
            spectrogram_shape,
        )))
    }

    pub fn get_waveform_tile(
        &self,
        (id, ch): IdCh,
        level: u32,
        tile_index: u32,
    ) -> anyhow::Result<Vec<u8>> {
        let tracklist = self.tracks.read();
        let track = tracklist
            .get(id)
            .filter(|track| ch < track.n_ch())
            .ok_or_else(|| anyhow::anyhow!("Track {id} does not exist"))?;
        let (wav, _) = track.channel_for_drawing(ch);
        let (revision, cached) = self
            .tiles
            .read()
            .cached_waveform_tile(id, ch, level, tile_index);
        if let Some(bytes) = cached {
            return Ok(bytes);
        }

        let bytes = encode_waveform_tile(wav.as_slice().unwrap(), revision, level, tile_index);
        self.tiles
            .write()
            .store_waveform_tile(id, ch, revision, level, tile_index, bytes.clone());
        Ok(bytes)
    }

    pub fn get_spectrogram_tile(
        &self,
        (id, ch): IdCh,
        level_x: u32,
        level_y: u32,
        tile_x: u32,
        tile_y: u32,
    ) -> anyhow::Result<Vec<u8>> {
        let analyzer = self.analyzer.read();
        let spectrogram = analyzer
            .get_spectrogram((id, ch))
            .ok_or_else(|| anyhow::anyhow!("Spectrogram {id}:{ch} does not exist"))?;
        Ok(self
            .tiles
            .read()
            .spectrogram_tile(spectrogram, level_x, level_y, tile_x, tile_y))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[allow(non_snake_case)]
    #[test]
    fn invalid_dB_range_leaves_analysis_config_unchanged() {
        let session = MultiTrackSession::new();
        let initial = SpecSetting::new();
        let initial_dB_range = session.analyzer.read().dB_range;
        let requested = SpecSetting {
            win_ms: initial.win_ms + 10.0,
            ..initial.clone()
        };

        for dB_range in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            assert!(session.set_config(&requested, dB_range).is_err());
            assert_eq!(*session.spec_setting.read(), initial);
            let analyzer = session.analyzer.read();
            assert_eq!(analyzer.setting, initial);
            assert_eq!(analyzer.dB_range, initial_dB_range);
        }

        session.set_config(&requested, 80.0).unwrap();
        assert_eq!(*session.spec_setting.read(), requested);
        assert_eq!(session.analyzer.read().dB_range, 80.0);
    }
}
