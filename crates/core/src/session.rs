use parking_lot::{RwLock, RwLockUpgradableReadGuard};

use crate::{
    AnalysisBounds, AudioRenderMetadata, GuardClippingMode, IdCh, MultiTrackAnalyzer,
    NormalizeTarget, ReloadResult, RenderTileCache, SpecSetting, SpectrogramTileRequest,
    TrackChannel, TrackInput, TrackList, TrackListChange, WaveformTileRequest,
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

    pub fn import_tracks(&self, inputs: Vec<TrackInput>) -> TrackListChange {
        let mut tracks = self.tracks.write();
        let (added, invalid, reload) = tracks.import(inputs);
        self.finish(&tracks, added, invalid, reload, vec![])
    }

    pub fn add_track(
        &self,
        id: usize,
        path: String,
        cancelled: impl Fn() -> bool,
    ) -> anyhow::Result<TrackListChange> {
        let mut tracks = self.tracks.write();
        anyhow::ensure!(!tracks.has(id), "Track already exists");
        tracks.add_track(id, path, cancelled)?;
        Ok(self.finish(&tracks, vec![id], vec![], Default::default(), vec![]))
    }

    pub fn reload_tracks(&self, ids: &[usize]) -> TrackListChange {
        let mut tracks = self.tracks.write();
        let reload = tracks.reload_tracks(ids);
        self.finish(&tracks, vec![], vec![], reload, vec![])
    }

    pub fn remove_tracks(&self, ids: &[usize]) -> TrackListChange {
        let mut tracks = self.tracks.write();
        let removed = tracks.remove_tracks(ids);
        self.finish(&tracks, vec![], vec![], Default::default(), removed)
    }

    fn finish(
        &self,
        tracks: &TrackList,
        added: Vec<usize>,
        invalid_paths: Vec<String>,
        reload: ReloadResult,
        removed: Vec<IdCh>,
    ) -> TrackListChange {
        let mut analyzer = self.analyzer.write();
        if !added.is_empty() {
            analyzer.add_tracks(tracks, &added);
        }
        if !reload.changed_ids.is_empty() {
            analyzer.reload_tracks(tracks, &reload.changed_ids);
        }
        if !removed.is_empty() {
            analyzer.remove_tracks(tracks, &removed);
        }
        let removed_ids: Vec<_> = removed
            .into_iter()
            .filter_map(|(id, ch)| (ch == 0).then_some(id))
            .collect();
        let mut analysis_changed = false;
        if !added.is_empty() || !removed_ids.is_empty() || !reload.changed_ids.is_empty() {
            let before = (analyzer.min_dB, analyzer.max_dB, analyzer.max_sr);
            analyzer.apply_track_list_changes(tracks);
            analysis_changed = before != (analyzer.min_dB, analyzer.max_dB, analyzer.max_sr);
            let mut changed = added.clone();
            changed.extend_from_slice(&reload.changed_ids);
            self.tiles
                .write()
                .edit_tracks(&changed, &removed_ids, analysis_changed);
        }
        TrackListChange {
            analysis_changed,
            added: added.into_iter().map(|id| tracks.info(id)).collect(),
            updated: reload
                .changed_ids
                .iter()
                .map(|&id| tracks.info(id))
                .collect(),
            removed_ids,
            analysis_bounds: AnalysisBounds {
                min_dB: analyzer.min_dB.into(),
                max_dB: analyzer.max_dB.into(),
            },
            reload,
            invalid_paths,
        }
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

    pub fn get_audio_render_metadata(
        &self,
        channels: &[TrackChannel],
    ) -> Vec<Option<AudioRenderMetadata>> {
        let tracks = self.tracks.read();
        let analyzer = self.analyzer.read();
        let tiles = self.tiles.read();
        channels
            .iter()
            .map(
                |&TrackChannel {
                     track_id: id,
                     channel: ch,
                 }| {
                    let track = tracks.get(id).filter(|t| ch < t.n_ch())?;
                    let (wav, clipped) = track.channel_for_drawing(ch);
                    let shape = analyzer.get_spectrogram((id, ch)).map(|spec| spec.dim());
                    Some(tiles.metadata(
                        id,
                        wav.as_slice().unwrap(),
                        track.sr(),
                        track.sec(),
                        clipped,
                        shape,
                    ))
                },
            )
            .collect()
    }

    pub fn get_limiter_gain_envelope(&self, id: usize) -> Option<Vec<f32>> {
        let tracks = self.tracks.read();
        let gain = tracks.get(id)?.guard_clipping_gain()?;
        Some(envelope(gain.iter().copied()))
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
            .spectrogram_tile(id, spectrogram, level_x, level_y, tile_x, tile_y))
    }
}

fn envelope(gain: impl ExactSizeIterator<Item = f32>) -> Vec<f32> {
    let len = gain.len();
    let bins = len.min(4096);
    let mut output = vec![f32::INFINITY; bins];
    for (index, value) in gain.enumerate() {
        let bin = index * bins / len;
        output[bin] = output[bin].min(value);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiter_preserves_minima_and_short_inputs() {
        assert_eq!(MultiTrackSession::new().get_limiter_gain_envelope(0), None);
        assert_eq!(envelope([0.2, 1.0, 0.4].into_iter()), [0.2, 1.0, 0.4]);
        assert!(envelope(std::iter::empty()).is_empty());
        let mut values = vec![1.; 8193];
        values[2] = 0.1;
        values[8192] = 0.3;
        let result = envelope(values.into_iter());
        assert_eq!(result.len(), 4096);
        assert_eq!(result[0], 0.1);
        assert_eq!(result[4095], 0.3);
    }

    #[test]
    fn batch_import_reopens_only_prior_paths_and_reuses_ids() {
        let session = MultiTrackSession::new();
        let input = || TrackInput {
            path: "../../samples/1kHz_100samples_sr8kHz.wav".into(),
        };
        let invalid = TrackInput {
            path: "../../samples/invalid_audio.wav".into(),
        };
        let change = session.import_tracks(vec![input(), invalid, input()]);
        assert_eq!(
            change.added.iter().map(|t| t.track_id).collect::<Vec<_>>(),
            [0, 2]
        );
        assert_eq!(change.invalid_paths, ["../../samples/invalid_audio.wav"]);
        let change = session.import_tracks(vec![input(), input()]);
        assert!(change.added.is_empty());
        assert_eq!(change.reload.unchanged_ids, [0]);
        assert_eq!(session.remove_tracks(&[0]).removed_ids, [0]);
        let change = session.import_tracks(vec![TrackInput {
            path: "../../samples/1kHz_1sec_sr24kHz.wav".into(),
        }]);
        assert_eq!(change.added[0].track_id, 0);
        assert_eq!(change.added[0].audio_revision, 1);
    }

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
