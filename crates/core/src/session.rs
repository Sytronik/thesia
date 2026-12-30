use parking_lot::RwLock;

use crate::{
    AnalysisBounds, AudioRenderMetadata, IdCh, MultiTrackAnalyzer, ReloadResult, RenderTileCache,
    SpectrogramTileRequest, TrackChannel, TrackInput, TrackList, TrackListChange,
    WaveformTileRequest, encode_waveform_tile,
};

pub struct MultiTrackSession {
    pub tracks: RwLock<TrackList>,
    pub analyzer: RwLock<MultiTrackAnalyzer>,
    pub tiles: RwLock<RenderTileCache>,
}

impl MultiTrackSession {
    pub fn new() -> Self {
        Self {
            tracks: RwLock::new(TrackList::new()),
            analyzer: RwLock::new(MultiTrackAnalyzer::new()),
            tiles: RwLock::new(RenderTileCache::default()),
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
            .filter_map(|(id, i_ch)| (i_ch == 0).then_some(id))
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
                     i_channel: i_ch,
                 }| {
                    let track = tracks.get(id).filter(|t| i_ch < t.n_ch())?;
                    let (wav, clipped) = track.channel_for_drawing(i_ch);
                    let shape = analyzer.get_spectrogram((id, i_ch)).map(|spec| spec.dim());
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
    pub fn get_playback_chunk(&self, id: usize, i_start_frame: usize) -> anyhow::Result<Vec<u8>> {
        const MAX_BYTES: usize = 1024 * 1024;
        let tracks = self.tracks.read();
        let track = tracks
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("Track {id} does not exist"))?;
        let n_bytes_per_frame = track.n_ch() * size_of::<f32>();
        let n_frames = (track.sr() as usize)
            .min(MAX_BYTES / n_bytes_per_frame)
            .min(track.channel(0).len().saturating_sub(i_start_frame));
        if n_frames == 0 {
            return Ok(Vec::new());
        }

        let mut bytes = Vec::with_capacity(n_frames * n_bytes_per_frame);
        for i_ch in 0..track.n_ch() {
            // Drawing can use the unclipped waveform. Playback uses the processed samples.
            let channel = track.channel(i_ch);
            let samples = &channel.as_slice().unwrap()[i_start_frame..i_start_frame + n_frames];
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
                    i_channel: i_ch,
                },
            level,
            i_tile,
        }: WaveformTileRequest,
    ) -> anyhow::Result<Vec<u8>> {
        let tracklist = self.tracks.read();
        let track = tracklist
            .get(id)
            .filter(|track| i_ch < track.n_ch())
            .ok_or_else(|| anyhow::anyhow!("Track {id} does not exist"))?;
        let (wav, _) = track.channel_for_drawing(i_ch);
        let (revision, cached) = self
            .tiles
            .read()
            .cached_waveform_tile(id, i_ch, level, i_tile);
        if let Some(bytes) = cached {
            return Ok(bytes);
        }

        let bytes = encode_waveform_tile(wav.as_slice().unwrap(), revision, level, i_tile);
        self.tiles
            .write()
            .store_waveform_tile(id, i_ch, revision, level, i_tile, bytes.clone());
        Ok(bytes)
    }

    pub fn get_spectrogram_tile(
        &self,
        SpectrogramTileRequest {
            source:
                TrackChannel {
                    track_id: id,
                    i_channel: i_ch,
                },
            level_x,
            level_y,
            i_tile_x,
            i_tile_y,
        }: SpectrogramTileRequest,
    ) -> anyhow::Result<Vec<u8>> {
        let analyzer = self.analyzer.read();
        let spectrogram = analyzer
            .get_spectrogram((id, i_ch))
            .ok_or_else(|| anyhow::anyhow!("Spectrogram {id}:{i_ch} does not exist"))?;
        Ok(self.tiles.read().spectrogram_tile(
            id,
            spectrogram,
            level_x,
            level_y,
            i_tile_x,
            i_tile_y,
        ))
    }
}

fn envelope(gain: impl ExactSizeIterator<Item = f32>) -> Vec<f32> {
    let len = gain.len();
    let n_bins = len.min(4096);
    let mut output = vec![f32::INFINITY; n_bins];
    for (i_gain, value) in gain.enumerate() {
        let i_bin = i_gain * n_bins / len;
        output[i_bin] = output[i_bin].min(value);
    }
    output
}

impl Default for MultiTrackSession {
    fn default() -> Self {
        Self::new()
    }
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
            let _reader = reader;
            let session = &session;
            scope.spawn(move || {
                let mut settings = session.analysis_settings();
                session.apply_settings(&settings).unwrap();
                settings.dB_range = 80.;
                session.apply_settings(&settings).unwrap();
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
        let n_track_frames = session.tracks.read()[0].channel(0).len();
        for (i_start_frame, n_frames) in [(123, 48000), (n_track_frames - 7, 7)] {
            let chunk = session.get_playback_chunk(0, i_start_frame).unwrap();
            assert_eq!(chunk.len(), n_frames * 2 * 4);
            let tracks = session.tracks.read();
            for i_ch in 0..2 {
                for i_frame in 0..n_frames {
                    let i_byte = (i_ch * n_frames + i_frame) * 4;
                    assert_eq!(
                        chunk[i_byte..i_byte + 4],
                        tracks[0].channel(i_ch)[i_start_frame + i_frame].to_le_bytes()
                    );
                }
            }
        }
        assert!(
            session
                .get_playback_chunk(0, n_track_frames)
                .unwrap()
                .is_empty()
        );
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
        let initial = crate::SpecSetting::new();
        let initial_dB_range = session.analyzer.read().dB_range;
        let requested = crate::SpecSetting {
            win_ms: initial.win_ms + 10.0,
            ..initial.clone()
        };

        for dB_range in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            assert!(
                session
                    .apply_settings(&crate::AnalysisSettings {
                        spec_setting: requested.clone(),
                        dB_range,
                        ..session.analysis_settings()
                    })
                    .is_err()
            );
            assert_eq!(session.analysis_settings().spec_setting, initial);
            let analyzer = session.analyzer.read();
            assert_eq!(analyzer.setting, initial);
            assert_eq!(analyzer.dB_range, initial_dB_range);
        }

        session
            .apply_settings(&crate::AnalysisSettings {
                spec_setting: requested.clone(),
                dB_range: 80.,
                ..session.analysis_settings()
            })
            .unwrap();
        assert_eq!(session.analysis_settings().spec_setting, requested);
        assert_eq!(session.analyzer.read().dB_range, 80.0);
    }
}
