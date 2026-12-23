use parking_lot::{RwLock, RwLockUpgradableReadGuard};

use crate::{
    AudioRenderMetadata, GuardClippingMode, IdCh, MultiTrackAnalyzer, NormalizeTarget,
    RenderTileCache, SpecSetting, SpectrogramTileRequest, TrackChannel, TrackList,
    WaveformTileRequest, encode_waveform_tile,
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

    pub fn set_common_audio_settings(
        &self,
        normalize: Option<NormalizeTarget>,
        guard_clipping: Option<GuardClippingMode>,
    ) {
        if normalize.is_none() && guard_clipping.is_none() {
            return;
        }

        // A queued writer would block playback reads behind long waveform tile computations.
        let tracks = self.tracks.upgradable_read();
        let target = normalize.unwrap_or(tracks.common_normalize);
        let mode = guard_clipping.unwrap_or(tracks.common_guard_clipping);
        if target == tracks.common_normalize && mode == tracks.common_guard_clipping {
            return;
        }

        let mut tracks = RwLockUpgradableReadGuard::upgrade(tracks);
        tracks.set_common_audio_settings(target, mode);
        self.analyzer.write().update_all_specs_imgs(&tracks);
        self.tiles.write().invalidate_all();
    }

    pub fn reload_tracks(&self, ids: &[usize]) -> crate::ReloadResult {
        let mut tracks = self.tracks.write();
        let batch = tracks.reload_tracks(ids);
        if !batch.changed_ids.is_empty() {
            self.analyzer
                .write()
                .reload_tracks(&tracks, &batch.changed_ids);
            self.tiles.write().invalidate_all();
        }
        batch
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
        TrackChannel {
            track_id: id,
            channel: ch,
        }: TrackChannel,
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

    /// Planar little-endian f32 for Web Audio. Bound both the lookahead and
    /// the message size, including for high sample rates and many channels.
    pub fn get_playback_chunk(&self, id: usize, start_frame: usize) -> anyhow::Result<Vec<u8>> {
        const MAX_BYTES: usize = 1024 * 1024;
        let tracks = self.tracks.read();
        let track = tracks
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("Track {id} does not exist"))?;
        let frame_bytes = track.n_ch() * size_of::<f32>();
        let frames = (track.sr() as usize)
            .min(MAX_BYTES / frame_bytes)
            .min(track.channel(0).len().saturating_sub(start_frame));
        if frames == 0 {
            return Ok(Vec::new());
        }

        let mut bytes = Vec::with_capacity(frames * frame_bytes);
        for ch in 0..track.n_ch() {
            // Drawing can use the unclipped waveform. Playback uses the processed samples.
            let channel = track.channel(ch);
            let samples = &channel.as_slice().unwrap()[start_frame..start_frame + frames];
            bytes.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
        }
        Ok(bytes)
    }

    pub fn get_waveform_tile(
        &self,
        WaveformTileRequest {
            source:
                TrackChannel {
                    track_id: id,
                    channel: ch,
                },
            level,
            tile_index,
        }: WaveformTileRequest,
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
        SpectrogramTileRequest {
            source:
                TrackChannel {
                    track_id: id,
                    channel: ch,
                },
            level_x,
            level_y,
            tile_x,
            tile_y,
        }: SpectrogramTileRequest,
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

    #[test]
    fn unchanged_audio_settings_do_not_wait_for_track_readers() {
        let session = MultiTrackSession::new();
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let reader = session.tracks.read();
            let target = reader.common_normalize;
            let mode = reader.common_guard_clipping;
            let session = &session;
            scope.spawn(move || {
                session.set_config(&SpecSetting::new(), 80.0).unwrap();
                session.set_common_audio_settings(None, None);
                session.set_common_audio_settings(Some(target), Some(mode));
                done.send(()).unwrap();
            });
            finished.recv_timeout(std::time::Duration::from_secs(5))
        })
        .expect("unchanged audio settings waited for a track reader");
    }

    #[test]
    fn playback_reads_bounded_channel_planes_and_short_final_chunk() {
        let session = MultiTrackSession::new();
        assert!(session.get_playback_chunk(0, 0).is_err());
        session
            .tracks
            .write()
            .add_track(0, "../../samples/stereo/sample_48k.wav".into(), || false)
            .unwrap();
        let end = session.tracks.read()[0].channel(0).len();
        for (start, frames) in [(123, 48000), (end - 7, 7)] {
            let chunk = session.get_playback_chunk(0, start).unwrap();
            assert_eq!(chunk.len(), frames * 2 * 4);
            let tracks = session.tracks.read();
            for ch in 0..2 {
                for i in 0..frames {
                    let offset = (ch * frames + i) * 4;
                    assert_eq!(
                        chunk[offset..offset + 4],
                        tracks[0].channel(ch)[start + i].to_le_bytes()
                    );
                }
            }
        }
        assert!(session.get_playback_chunk(0, end).unwrap().is_empty());
        assert!(
            session
                .get_playback_chunk(0, usize::MAX)
                .unwrap()
                .is_empty()
        );
    }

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
