use std::fmt;
use std::ops::Index;
use std::path::PathBuf;
use std::sync::Arc;

use identity_hash::{IntMap, IntSet};
use ndarray::prelude::*;
use rayon::prelude::*;
use symphonia::core::errors::Error as SymphoniaError;

use super::IdChVec;
use super::audio::{Audio, AudioFormatInfo, open_audio_file, open_audio_file_until};
use super::dynamics::{
    AudioStats, GuardClippingMode, GuardClippingStats, Normalize, NormalizeTarget, StatCalculator,
};
use super::spectrogram::{SpecSetting, SrWinNfft};
use super::tuple_hasher::TupleIntSet;
use super::utils::unique_filenames;

macro_rules! iter_filtered {
    ($vec: expr) => {
        $vec.iter().filter_map(|x| x.as_ref())
    };
}

macro_rules! par_iter_mut_filtered {
    ($vec: expr) => {
        $vec.par_iter_mut().filter_map(|x| x.as_mut())
    };
}

macro_rules! indexed_iter_filtered {
    ($vec: expr) => {
        $vec.iter()
            .enumerate()
            .filter_map(|(i, x)| x.as_ref().map(|x| (i, x)))
    };
}

macro_rules! indexed_par_iter_mut_filtered {
    ($vec: expr) => {
        $vec.par_iter_mut()
            .enumerate()
            .filter_map(|(i, x)| x.as_mut().map(|x| (i, x)))
    };
}

#[readonly::make]
pub struct AudioTrack {
    pub format_info: AudioFormatInfo,
    path: PathBuf,
    original: Arc<Audio>,
    audio: Arc<Audio>,
    stat_calculator: StatCalculator,
}

impl AudioTrack {
    pub fn new(path_str: String) -> Result<Self, anyhow::Error> {
        Self::new_until(path_str, || false)
    }

    fn new_until(path_str: String, cancelled: impl Fn() -> bool) -> anyhow::Result<Self> {
        let path = PathBuf::from(path_str).canonicalize()?;
        Self::from_path(path, cancelled)
    }
    fn from_path(path: PathBuf, cancelled: impl Fn() -> bool) -> anyhow::Result<Self> {
        let (wavs, format_info) = open_audio_file_until(&path, cancelled)?;
        let mut stat_calculator =
            StatCalculator::new(wavs.shape()[0] as u32, format_info.sample_rate);
        let original = Arc::new(Audio::new(
            wavs,
            format_info.sample_rate,
            &mut stat_calculator,
        ));

        let audio = Arc::clone(&original);

        Ok(AudioTrack {
            format_info,
            path,
            original,
            audio,
            stat_calculator,
        })
    }

    pub fn reload(&mut self) -> Result<bool, SymphoniaError> {
        let (wavs, format_info) = open_audio_file(self.path.to_string_lossy().as_ref())?;
        if wavs.view() == self.original.view() && format_info == self.format_info {
            return Ok(false);
        }
        self.stat_calculator
            .change_parameters(wavs.shape()[0] as u32, format_info.sample_rate);
        let original = Arc::new(Audio::new(
            wavs,
            format_info.sample_rate,
            &mut self.stat_calculator,
        ));

        self.format_info = format_info;
        self.original = original;
        self.audio = Arc::clone(&self.original);

        Ok(true)
    }

    #[inline]
    pub fn channel(&'_ self, i_ch: usize) -> ArrayView1<'_, f32> {
        self.audio.channel(i_ch)
    }

    pub fn interleaved_samples(&self) -> Vec<f32> {
        self.audio.interleaved_samples()
    }

    #[inline]
    pub fn channel_for_drawing(&'_ self, i_ch: usize) -> (ArrayView1<'_, f32>, bool) {
        self.audio.channel_for_drawing(i_ch)
    }

    #[inline]
    pub fn path_string(&self) -> String {
        self.path.as_os_str().to_string_lossy().into_owned()
    }

    #[inline]
    pub fn sample_rate(&self) -> u32 {
        self.audio.sample_rate
    }

    #[inline]
    pub fn n_ch(&self) -> usize {
        self.audio.n_ch()
    }

    #[inline]
    pub fn sec(&self) -> f64 {
        self.audio.sec()
    }

    #[inline]
    pub fn stats(&self) -> &AudioStats {
        &self.audio.stats
    }

    #[inline]
    pub fn guard_clipping_gain(&self) -> Option<CowArray<'_, f32, Ix2>> {
        self.audio.guard_clipping_gain()
    }

    #[inline]
    pub fn format_guard_clip_stats(
        &self,
        mode: GuardClippingMode,
        format_ch_stat: impl Fn((isize, &GuardClippingStats)) -> Option<(isize, String)>,
    ) -> Vec<(isize, String)> {
        self.audio.format_guard_clip_stats(mode, format_ch_stat)
    }
}

impl Normalize for AudioTrack {
    #[inline]
    fn stats_for_normalize(&self) -> &AudioStats {
        &self.original.stats
    }

    fn apply_gain(&mut self, gain: f32, guard_clipping_mode: GuardClippingMode) {
        if !gain.is_finite() || gain == 1. {
            self.audio.clone_from(&self.original);
        } else {
            Arc::make_mut(&mut self.audio).mutate(
                |wavs| {
                    azip!((y in wavs, x in self.original.view()) *y = gain * x);
                },
                &mut self.stat_calculator,
                guard_clipping_mode,
            );
        }
    }
}

impl fmt::Debug for AudioTrack {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "AudioTrack {{\n\
                path: {},\n sr: {} Hz, n_ch: {}, length: {}, sec: {}\n\
            }}",
            self.path.to_str().unwrap_or("err on path-to-str"),
            self.sample_rate(),
            self.n_ch(),
            self.audio.len(),
            self.sec(),
        )
    }
}

#[derive(Default, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReloadResult {
    pub changed_ids: Vec<usize>,
    pub unchanged_ids: Vec<usize>,
    pub failed_ids: Vec<usize>,
}

#[readonly::make]
pub struct TrackList {
    pub max_sec: f64,
    pub common_normalize: NormalizeTarget,
    pub common_guard_clipping: GuardClippingMode,
    tracks: Vec<Option<AudioTrack>>,
    revisions: IntMap<usize, u64>,
    filenames: Vec<Option<String>>,
    id_max_sec: usize,
}

impl TrackList {
    pub fn new() -> Self {
        TrackList {
            max_sec: 0.,
            common_normalize: NormalizeTarget::Off,
            common_guard_clipping: GuardClippingMode::ReduceGlobalLevel,
            tracks: vec![None],
            revisions: Default::default(),
            filenames: Vec::new(),
            id_max_sec: 0,
        }
    }

    pub fn info(&self, track_id: usize) -> crate::TrackInfo {
        let track = &self[track_id];
        crate::TrackInfo {
            track_id,
            n_channels: track.n_ch(),
            sample_rate: track.sample_rate(),
            duration_sec: track.sec(),
            audio_revision: self.revisions[&track_id],
        }
    }

    pub(crate) fn import(
        &mut self,
        inputs: Vec<crate::TrackInput>,
    ) -> (Vec<usize>, Vec<String>, ReloadResult) {
        // Only paths present at the start of the batch count as reopens.
        let mut known = std::collections::HashMap::new();
        for (id, track) in indexed_iter_filtered!(self.tracks) {
            known.entry(track.path.clone()).or_insert(id);
        }
        let mut existing = Vec::new();
        let mut slots = (0..).filter(|&id| !self.has(id));
        let pending: Vec<_> = inputs
            .into_iter()
            .filter_map(|input| {
                let path = PathBuf::from(&input.path).canonicalize().ok();
                if let Some(&id) = path.as_ref().and_then(|p| known.get(p)) {
                    existing.push(id);
                    return None;
                }
                Some((slots.next().unwrap(), input.path, path))
            })
            .collect();
        let decoded: Vec<_> = pending
            .into_par_iter()
            .map(|(id, raw, path)| {
                let mut track = path
                    .and_then(|p| AudioTrack::from_path(p, || false).ok())
                    .ok_or(raw)?;
                track.normalize(self.common_normalize, self.common_guard_clipping);
                Ok((id, track))
            })
            .collect();
        let mut added = Vec::new();
        let mut invalid = Vec::new();
        for result in decoded {
            match result {
                Ok(pair) => added.push(pair),
                Err(path) => invalid.push(path),
            }
        }
        let ids = self.insert_tracks(added);
        (ids, invalid, self.reload_tracks(&existing))
    }

    pub(crate) fn add_track(
        &mut self,
        id: usize,
        path: String,
        cancelled: impl Fn() -> bool,
    ) -> anyhow::Result<()> {
        let mut track = AudioTrack::new_until(path, &cancelled)?;
        anyhow::ensure!(!cancelled(), "Audio import cancelled");
        track.normalize(self.common_normalize, self.common_guard_clipping);
        self.insert_tracks(vec![(id, track)]);
        Ok(())
    }

    fn insert_tracks(&mut self, id_tracks: Vec<(usize, AudioTrack)>) -> Vec<usize> {
        let mut added_ids = Vec::with_capacity(id_tracks.len());
        for (id, track) in id_tracks.into_iter() {
            let sec = track.sec();
            if sec > self.max_sec {
                self.max_sec = sec;
                self.id_max_sec = id;
            }
            if id >= self.tracks.len() {
                self.tracks
                    .extend((self.tracks.len()..(id + 1)).map(|_| None));
            }
            self.revisions
                .entry(id)
                .and_modify(|v| *v += 1)
                .or_insert(0);
            self.tracks[id].replace(track);
            added_ids.push(id);
        }

        self.update_filenames();
        added_ids
    }

    pub fn reload_tracks(&mut self, ids: &[usize]) -> ReloadResult {
        let mut pending: IntSet<_> = ids.iter().copied().collect();
        let mut results: IntMap<_, _> = indexed_par_iter_mut_filtered!(self.tracks)
            .filter(|(id, _)| pending.contains(id))
            .map(|(id, track)| {
                let result = track.reload();
                if let Ok(true) = result {
                    track.normalize(self.common_normalize, self.common_guard_clipping);
                }
                (id, result)
            })
            .collect();
        let mut batch = ReloadResult::default();
        for &id in ids {
            if !pending.remove(&id) {
                continue;
            }
            match results.remove(&id) {
                Some(Ok(true)) => batch.changed_ids.push(id),
                Some(Ok(false)) => batch.unchanged_ids.push(id),
                _ => batch.failed_ids.push(id),
            }
        }
        if !batch.changed_ids.is_empty() {
            self.update_max_sec();
            for id in &batch.changed_ids {
                *self.revisions.get_mut(id).unwrap() += 1;
            }
        }
        batch
    }

    pub fn remove_tracks(&mut self, id_list: &[usize]) -> IdChVec {
        let mut need_update_max_sec = false;
        let mut removed_id_ch_tuples = IdChVec::new();
        for &id in id_list {
            if id < self.tracks.len()
                && let Some(removed) = self.tracks[id].take()
            {
                for i_ch in 0..removed.n_ch() {
                    removed_id_ch_tuples.push((id, i_ch));
                }
                if id == self.id_max_sec {
                    need_update_max_sec = true;
                }
                continue;
            }
            eprintln!("Track ID {} does not exist! Skip removing it ...", id);
        }
        let last_id = self
            .tracks
            .iter()
            .enumerate()
            .rev()
            .find_map(|(i_track, x)| if x.is_some() { Some(i_track) } else { None });
        match last_id {
            Some(last_id) if self.tracks.len() > 2 * (last_id + 1) => {
                self.tracks.truncate(last_id + 1);
                self.tracks.shrink_to_fit();
            }
            None => {
                self.tracks.truncate(1);
                self.tracks.shrink_to_fit();
            }
            _ => {}
        }

        if need_update_max_sec {
            self.update_max_sec();
        }
        self.update_filenames();
        removed_id_ch_tuples
    }

    fn update_max_sec(&mut self) {
        let (id, max_sec) = indexed_iter_filtered!(self.tracks)
            .map(|(id, track)| (id, track.sec()))
            .fold(
                (0, 0.),
                |(id_max, max), (id, sec)| {
                    if sec > max { (id, sec) } else { (id_max, max) }
                },
            );
        self.id_max_sec = id;
        self.max_sec = max_sec;
    }

    /// Returns whether the tracks were reprocessed.
    pub fn set_common_audio_settings(
        &mut self,
        target: NormalizeTarget,
        mode: GuardClippingMode,
    ) -> bool {
        if self.common_normalize == target && self.common_guard_clipping == mode {
            return false;
        }
        self.common_normalize = target;
        self.common_guard_clipping = mode;
        self.apply_normalize_guard_clipping();
        for id in self.all_ids() {
            *self.revisions.get_mut(&id).unwrap() += 1;
        }
        true
    }

    #[inline]
    pub fn all_ids(&self) -> Vec<usize> {
        indexed_iter_filtered!(self.tracks)
            .map(|(id, _)| id)
            .collect()
    }

    #[inline]
    pub fn all_id_set(&self) -> IntSet<usize> {
        indexed_iter_filtered!(self.tracks)
            .map(|(id, _)| id)
            .collect()
    }

    #[inline]
    pub fn id_ch_tuples(&self) -> IdChVec {
        self.id_ch_tuples_from(&self.all_ids())
    }

    #[inline]
    pub fn id_ch_tuples_from(&self, id_list: &[usize]) -> IdChVec {
        id_list
            .iter()
            .filter(|&&id| self.has(id))
            .flat_map(|&id| {
                let n_ch = self[id].n_ch();
                (0..n_ch).map(move |i_ch| (id, i_ch))
            })
            .collect()
    }

    #[inline]
    pub fn max_sample_rate(&self) -> u32 {
        iter_filtered!(self.tracks)
            .map(|track| track.sample_rate())
            .max()
            .unwrap_or(0)
    }

    #[inline]
    pub fn construct_sr_win_nfft_set(
        &self,
        ids: &[usize],
        setting: &SpecSetting,
    ) -> TupleIntSet<SrWinNfft> {
        ids.iter()
            .map(|&id| setting.sr_win_nfft(self[id].sample_rate()))
            .collect()
    }

    #[inline]
    pub fn construct_all_sr_win_nfft_set(&self, setting: &SpecSetting) -> TupleIntSet<SrWinNfft> {
        self.construct_sr_win_nfft_set(&self.all_ids(), setting)
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.tracks.is_empty() || self.tracks.iter().all(|x| x.is_none())
    }

    #[inline]
    pub fn has(&self, id: usize) -> bool {
        id < self.tracks.len() && self.tracks[id].is_some()
    }

    #[inline]
    pub fn get(&self, id: usize) -> Option<&AudioTrack> {
        (id < self.tracks.len())
            .then(|| self.tracks[id].as_ref())
            .flatten()
    }

    #[inline]
    pub fn filename(&self, id: usize) -> &str {
        self.filenames[id].as_ref().map_or("", |x| x)
    }

    fn update_filenames(&mut self) {
        let paths: IntMap<_, _> = indexed_iter_filtered!(self.tracks)
            .map(|(id, track)| (id, track.path.clone()))
            .collect();
        let mut filenames = unique_filenames(paths);
        self.filenames = (0..self.tracks.len())
            .map(|i_track| filenames.remove(&i_track))
            .collect();
    }

    fn apply_normalize_guard_clipping(&mut self) {
        par_iter_mut_filtered!(self.tracks).for_each(|track| {
            track.normalize(self.common_normalize, self.common_guard_clipping);
        });
    }
}

impl Index<usize> for TrackList {
    type Output = AudioTrack;
    fn index(&self, i_track: usize) -> &Self::Output {
        self.tracks[i_track]
            .as_ref()
            .expect("[get_track] Wrong Track ID!")
    }
}

impl Default for TrackList {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use approx::assert_abs_diff_eq;

    use super::*;

    #[test]
    fn duplicate_reload() {
        let mut tracks = TrackList::new();
        tracks
            .add_track(0, "../../samples/sample_48k.wav".into(), || false)
            .unwrap();
        assert_eq!(tracks.reload_tracks(&[0, 0]).unchanged_ids, [0]);
        assert_eq!(tracks.reload_tracks(&[]), ReloadResult::default());
        let result = tracks.reload_tracks(&[8, 0, 8, usize::MAX]);
        assert_eq!(result.failed_ids, [8, usize::MAX]);
        assert_eq!(result.unchanged_ids, [0]);
    }

    #[test]
    fn calc_loudness_works() {
        let track = AudioTrack::new("../../samples/sample_48k.wav".into()).unwrap();
        assert_abs_diff_eq!(track.stats().global_lufs, -26.20331705029079);
    }

    #[test]
    fn track_list_add_remove_updates_ids_paths_and_metadata() {
        let mut tracklist = TrackList::new();
        let ids = vec![0, 2];
        let paths = vec![
            "../../samples/1kHz_1sec_sr24kHz.wav".to_string(),
            "../../samples/sample_8k.wav".to_string(),
        ];

        for (&id, path) in ids.iter().zip(paths) {
            tracklist.add_track(id, path, || false).unwrap();
        }
        let mut added_ids = tracklist.all_ids();
        added_ids.sort();

        assert_eq!(added_ids, ids);
        assert_eq!(tracklist.all_ids(), ids);
        assert_eq!(tracklist.id_ch_tuples(), vec![(0, 0), (2, 0)]);
        assert_eq!(tracklist.filename(0), "1kHz_1sec_sr24kHz.wav");
        assert_eq!(tracklist.filename(2), "sample_8k.wav");

        let sec_0 = tracklist[0].sec();
        let sec_2 = tracklist[2].sec();
        assert_abs_diff_eq!(tracklist.max_sec, sec_0.max(sec_2));
        assert_eq!(tracklist.max_sample_rate(), 24_000);

        let (max_id, other_id) = if sec_0 >= sec_2 { (0, 2) } else { (2, 0) };
        let removed = tracklist.remove_tracks(&[max_id]);

        assert_eq!(removed, vec![(max_id, 0)]);
        assert!(!tracklist.has(max_id));
        assert!(tracklist.has(other_id));
        assert_abs_diff_eq!(tracklist.max_sec, tracklist[other_id].sec());
        assert_eq!(
            tracklist.max_sample_rate(),
            tracklist[other_id].sample_rate()
        );

        let removed = tracklist.remove_tracks(&[other_id]);

        assert_eq!(removed, vec![(other_id, 0)]);
        assert!(tracklist.is_empty());
        assert_abs_diff_eq!(tracklist.max_sec, 0.0);
        assert_eq!(tracklist.max_sample_rate(), 0);
    }
}
