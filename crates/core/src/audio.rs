use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::Path;

use ndarray::prelude::*;
use rayon::prelude::*;
use serde::Deserialize;
use serde::Serialize;
use symphonia::core::audio::GenericAudioBufferRef;
use symphonia::core::codecs::audio::AudioCodecParameters;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{Track as SymphoniaTrack, probe::Hint};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::units::Timestamp;

use super::dynamics::{
    AudioStats, GuardClipping, GuardClippingMode, GuardClippingResult, GuardClippingStats,
    LimiterManager, MaxPeak, StatCalculator,
};

#[readonly::make]
#[derive(PartialEq, Clone)]
pub struct Audio {
    wavs: Array2<f32>,
    pub sample_rate: u32,
    pub stats: AudioStats,
    guard_clip_result: GuardClippingResult<Ix2>,
    guard_clip_stats: Array1<GuardClippingStats>,
}

impl Audio {
    pub fn new(wavs: Array2<f32>, sample_rate: u32, stat_calculator: &mut StatCalculator) -> Self {
        let stats = stat_calculator.calc(wavs.view());
        let guard_clip_result = GuardClippingResult::GlobalGain((1., wavs.raw_dim()));
        let guard_clip_stats = Array1::default(wavs.shape()[0]);
        Self {
            wavs,
            sample_rate,
            stats,
            guard_clip_result,
            guard_clip_stats,
        }
    }

    pub fn view(&'_ self) -> ArrayView2<'_, f32> {
        self.wavs.view()
    }

    pub fn mutate<F>(
        &mut self,
        f: F,
        stat_calculator: &mut StatCalculator,
        guard_clipping_mode: GuardClippingMode,
    ) where
        F: Fn(&mut ArrayRef2<f32>),
    {
        f(&mut self.wavs);
        let guard_clip_result = self.guard_clipping(guard_clipping_mode);
        self.guard_clip_stats = (&guard_clip_result).into();
        self.guard_clip_result = guard_clip_result;
        self.update_stats(stat_calculator);
    }

    #[inline]
    pub fn channel(&'_ self, i_ch: usize) -> ArrayView1<'_, f32> {
        self.wavs.slice(s![i_ch, ..])
    }

    #[inline]
    pub fn channel_for_drawing(&'_ self, i_ch: usize) -> (ArrayView1<'_, f32>, bool) {
        match &self.guard_clip_result {
            GuardClippingResult::WavBeforeClip(before_clip) => {
                (before_clip.slice(s![i_ch, ..]), true)
            }
            _ => (self.wavs.slice(s![i_ch, ..]), false),
        }
    }

    #[inline]
    pub fn guard_clipping_gain(&self) -> Option<CowArray<'_, f32, Ix2>> {
        match &self.guard_clip_result {
            GuardClippingResult::GainSequence(gain_seq) => {
                if gain_seq.iter().any(|&x| x < 1.) {
                    Some(gain_seq.into())
                } else {
                    Some(Array2::from_elem((1, 1), 1f32).into())
                }
            }
            _ => None,
        }
    }

    #[inline]
    pub fn format_guard_clip_stats(
        &self,
        mode: GuardClippingMode,
        format_ch_stat: impl Fn((isize, &GuardClippingStats)) -> Option<(isize, String)>,
    ) -> Vec<(isize, String)> {
        match mode {
            GuardClippingMode::Clip => self
                .guard_clip_stats
                .indexed_iter()
                .map(|(i_ch, stat)| (i_ch as isize, stat))
                .filter_map(format_ch_stat)
                .collect(),
            _ => std::iter::once((-1, &self.guard_clip_stats[0]))
                .filter_map(format_ch_stat)
                .collect(),
        }
    }

    #[inline]
    pub fn n_ch(&self) -> usize {
        self.wavs.shape()[0]
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.wavs.shape()[1]
    }

    #[inline]
    pub fn sec(&self) -> f64 {
        self.wavs.shape()[1] as f64 / self.sample_rate as f64
    }

    fn update_stats(&mut self, stat_calculator: &mut StatCalculator) {
        self.stats = stat_calculator.calc(self.view());
    }
}

impl GuardClipping<Ix2> for Audio {
    fn clip(&mut self) -> GuardClippingResult<Ix2> {
        let before_clip = self.wavs.clone();
        self.wavs
            .axis_iter_mut(Axis(0))
            .into_par_iter()
            .for_each(|mut channel| {
                channel.mapv_inplace(|x| x.clamp(-1., 1.));
            });
        GuardClippingResult::WavBeforeClip(before_clip)
    }

    fn reduce_global_level(&mut self) -> GuardClippingResult<Ix2> {
        let peak = self.wavs.max_peak() as f64;
        if peak > 1. {
            let gain = 1. / peak;
            self.wavs
                .axis_iter_mut(Axis(0))
                .into_par_iter()
                .for_each(|mut channel| {
                    channel.mapv_inplace(|x| ((x as f64 * gain) as f32).clamp(-1., 1.));
                });
            GuardClippingResult::GlobalGain((gain as f32, self.wavs.raw_dim()))
        } else {
            GuardClippingResult::GlobalGain((1., self.wavs.raw_dim()))
        }
    }

    fn limit(&mut self) -> GuardClippingResult<Ix2> {
        thread_local! {
            static LIMITER_MANAGER: RefCell<LimiterManager> = RefCell::new(LimiterManager::new());
        }

        let peak = self.wavs.max_peak();
        let gain_shape = (1, self.wavs.shape()[1]);
        let gain_seq = if peak > 1. {
            let gain_seq = LIMITER_MANAGER.with_borrow_mut(|manager| {
                let limiter = manager.get_or_insert(self.sample_rate);
                limiter.process_inplace(&mut self.wavs)
            });
            gain_seq.into_shape_with_order(gain_shape).unwrap()
        } else {
            Array2::ones(gain_shape)
        };
        GuardClippingResult::GainSequence(gain_seq)
    }
}

impl Audio {
    pub fn interleaved_samples(&self) -> Vec<f32> {
        let n_ch = self.wavs.shape()[0];
        let n_samples = self.wavs.shape()[1];
        let mut samples = Vec::with_capacity(n_ch * n_samples);
        for i_sample in 0..n_samples {
            for i_ch in 0..n_ch {
                samples.push(self.wavs[(i_ch, i_sample)]);
            }
        }
        samples
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFormatInfo {
    pub name: String,
    pub sample_rate: u32,
    pub bit_depth: String,
    pub bitrate: String,
}

impl AudioFormatInfo {
    pub fn from_decoding_result(
        format_name: &str,
        codec_name: &str,
        codec_params: &AudioCodecParameters,
        found_sample_rate: u32,
        found_sample_format: &str,
        n_packet_bytes: usize,
        decoded_wav_len: usize,
    ) -> Self {
        let format_name = format_name.replace("wave", "wav");
        let name = if format_name == codec_name {
            format_name
        } else {
            format!("{} - {}", format_name, codec_name)
        };
        if codec_name == "alac" {
            return Self {
                name,
                sample_rate: found_sample_rate,
                bit_depth: found_sample_format.into(),
                bitrate: "".into(),
            };
        }
        if name.starts_with("wav") {
            return Self {
                name,
                sample_rate: found_sample_rate,
                ..Default::default()
            };
        }
        let (bit_depth, bitrate) = match (
            codec_params.sample_format,
            codec_params.bits_per_sample,
            codec_params.bits_per_coded_sample,
        ) {
            (Some(sample_format), _, _) => (format!("{:?}", sample_format), "".into()),
            (None, Some(bits_per_sample), _) => (format!("{} bit", bits_per_sample), "".into()),
            (None, None, Some(bits_per_coded_sample)) => {
                let kbps =
                    (bits_per_coded_sample as usize * found_sample_rate as usize) as f64 / 1000.0;
                ("".into(), format!("{} kbps", kbps.round() as usize))
            }
            (None, None, None) => {
                let kbps = (n_packet_bytes * 8) as f64 * found_sample_rate as f64
                    / decoded_wav_len as f64
                    / 1000.;
                ("".into(), format!("{} kbps", kbps.round() as usize))
            }
        };
        Self {
            name,
            sample_rate: found_sample_rate,
            bit_depth,
            bitrate,
        }
    }
}

pub fn open_audio_file(
    path: impl AsRef<Path>,
) -> Result<(Array2<f32>, AudioFormatInfo), SymphoniaError> {
    open_audio_file_until(path, || false)
}

pub(crate) fn open_audio_file_until(
    path: impl AsRef<Path>,
    cancelled: impl Fn() -> bool,
) -> Result<(Array2<f32>, AudioFormatInfo), SymphoniaError> {
    let path = path.as_ref();
    let src = fs::File::open(path)?;

    // Create the media source stream.
    let mss = MediaSourceStream::new(Box::new(src), Default::default());

    // Create a probe hint using the file's extension. [Optional]
    let mut hint = Hint::new();
    if let Some(ext) = path.extension() {
        let ext = ext.to_string_lossy();
        hint.with_extension(&ext);
    }

    // Probe the media source.
    let mut format = symphonia::default::get_probe().probe(
        &hint,
        mss,
        Default::default(),
        Default::default(),
    )?;

    // Find the first audio track with a known (decodeable) codec.
    let SymphoniaTrack {
        id: track_id,
        codec_params,
        language: _,
        time_base,
        num_frames: n_frames,
        ..
    } = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.as_ref().is_some_and(|p| p.audio().is_some()))
        .ok_or_else(|| {
            SymphoniaError::IoError(io::Error::new(
                io::ErrorKind::InvalidData,
                "no audio track found",
            ))
        })?
        .clone();
    let codec_params = codec_params.as_ref().unwrap().audio().unwrap();
    let mut n_ch = codec_params.channels.as_ref().map_or(0, |c| c.count());
    let mut sr = codec_params.sample_rate.unwrap_or_default();

    // Create a decoder for the track.
    // Use the default options for the decoder.
    let mut decoder =
        symphonia::default::get_codecs().make_audio_decoder(codec_params, &Default::default())?;

    let total_duration_sec = match (time_base, n_frames) {
        (Some(tb), Some(nf)) => Timestamp::try_from(nf)
            .ok()
            .and_then(|ts| tb.calc_time(ts))
            .map_or(0.0, |time| time.as_secs_f64()),
        _ => 0.0,
    };
    let n_samples = (sr as f64 * total_duration_sec).ceil() as usize;
    let mut planes = vec![Vec::with_capacity(n_samples); n_ch];
    let mut found_sample_format = "";
    let mut n_packet_bytes = 0;
    // The decode loop.
    loop {
        if cancelled() {
            return Err(SymphoniaError::IoError(io::Error::new(
                io::ErrorKind::Interrupted,
                "Audio import cancelled",
            )));
        }

        // Get the next packet from the media format.
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => {
                // Reached the end of the stream.
                break;
            }
            Err(err) => return Err(err),
        };

        // Consume any new metadata that has been read since the last packet.
        while !format.metadata().is_latest() {
            // Pop the old head of the metadata queue.
            format.metadata().pop();

            // Consume the new metadata at the head of the metadata queue.
        }

        // If the packet does not belong to the selected track, skip over it.
        if packet.track_id != track_id {
            continue;
        }

        // Decode the packet into audio samples.
        match decoder.decode(&packet) {
            Ok(_decoded) => {
                if found_sample_format.is_empty() {
                    found_sample_format = match _decoded {
                        GenericAudioBufferRef::U8(_) | GenericAudioBufferRef::S8(_) => "8 bit",
                        GenericAudioBufferRef::U16(_) | GenericAudioBufferRef::S16(_) => "16 bit",
                        GenericAudioBufferRef::U24(_) | GenericAudioBufferRef::S24(_) => "24 bit",
                        GenericAudioBufferRef::U32(_) | GenericAudioBufferRef::S32(_) => "32 bit",
                        GenericAudioBufferRef::F32(_) => "32 bit",
                        GenericAudioBufferRef::F64(_) => "64 bit",
                    };
                }
                let n_decoded_channels = _decoded.num_planes();
                if n_decoded_channels != n_ch {
                    planes.resize_with(n_decoded_channels, || Vec::with_capacity(n_samples));
                    n_ch = n_decoded_channels;
                }
                let found_sr = _decoded.spec().rate();
                if sr != found_sr {
                    sr = found_sr;
                }
                let mut slices: Vec<_> = planes
                    .iter_mut()
                    .map(|plane| {
                        let prev_len = plane.len();
                        plane.resize(prev_len + _decoded.samples_planar(), 0.);
                        &mut plane[prev_len..]
                    })
                    .collect();
                _decoded.copy_to_slice_planar(&mut slices);
                n_packet_bytes += packet.data.len();
            }
            Err(SymphoniaError::IoError(_)) => {
                // The packet failed to decode due to an IO error, skip the packet.
                continue;
            }
            Err(SymphoniaError::DecodeError(err)) => {
                // The packet failed to decode due to invalid data, skip the packet.
                println!(
                    "[Warning] DecodeError by wrong packet of audio file: {}",
                    err
                );
                continue;
            }
            Err(err) => return Err(err),
        }
    }

    if n_ch == 0 {
        return Err(SymphoniaError::IoError(io::Error::new(
            io::ErrorKind::InvalidData,
            "no audio channels found",
        )));
    }
    let mut vec: Vec<_> = planes.into_iter().flatten().collect();
    if vec.len() / n_ch == 0 {
        return Err(SymphoniaError::IoError(io::Error::new(
            io::ErrorKind::InvalidData,
            "no audio samples decoded",
        )));
    }
    let shape = (n_ch, vec.len() / n_ch);
    vec.truncate(shape.0 * shape.1); // defensive code
    let wavs = Array2::from_shape_vec(shape, vec).unwrap();

    let format_info = AudioFormatInfo::from_decoding_result(
        format.format_info().short_name,
        decoder.codec_info().short_name,
        codec_params,
        sr,
        found_sample_format,
        n_packet_bytes,
        wavs.shape()[1],
    );
    Ok((wavs, format_info))
}

#[cfg(test)]
mod tests {
    use super::*;
    use approx::assert_abs_diff_eq;
    use itertools::Itertools;
    use ndarray::{Array1, Array2, Dim, arr2};

    fn test_stats() -> AudioStats {
        AudioStats::new_for_test(-23.0, -12.0, 0.5, -6.0)
    }

    fn test_audio(
        wavs: Array2<f32>,
        guard_clip_result: GuardClippingResult<Ix2>,
        guard_clip_stats: Array1<GuardClippingStats>,
    ) -> Audio {
        Audio {
            wavs,
            sample_rate: 1000,
            stats: test_stats(),
            guard_clip_result,
            guard_clip_stats,
        }
    }

    #[test]
    fn open_audio_works() {
        let paths = [
            "../../samples/sample_48k.wav",
            "../../samples/sample_48k_wav_no_extension",
        ];
        let format_infos = [
            AudioFormatInfo {
                name: "wav - pcm_s16le".into(),
                sample_rate: 48000,
                bit_depth: "".into(),
                bitrate: "".into(),
            },
            AudioFormatInfo {
                name: "wav - pcm_s16le".into(),
                sample_rate: 48000,
                bit_depth: "".into(),
                bitrate: "".into(),
            },
        ];
        for (path, format_info_answer) in paths.into_iter().zip(format_infos.into_iter()) {
            let (wavs, format_info) = open_audio_file(path).unwrap();
            let arr = arr1(&[
                0.00000000e+00f32,
                0.00000000e+00,
                0.00000000e+00,
                0.00000000e+00,
                0.00000000e+00,
                0.00000000e+00,
                0.00000000e+00,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                -3.051_757_8e-5,
                0.00000000e+00,
            ]);
            assert_eq!(wavs.shape(), &[1, 2113529]);
            let (&min, &max) = wavs.iter().minmax().into_option().unwrap();
            assert_eq!((min, max), (-0.203_552_25, 0.234_344_48));
            assert_eq!(wavs.slice(s![0, ..arr.len()]), arr);
            assert_eq!(format_info, format_info_answer);
        }
    }

    #[test]
    fn interleaved_samples_use_frame_major_channel_order() {
        let wavs = arr2(&[[1.0f32, 2.0, 3.0], [10.0, 20.0, 30.0]]);
        let raw_dim = wavs.raw_dim();
        let audio = test_audio(
            wavs,
            GuardClippingResult::GlobalGain((1.0, raw_dim)),
            Array1::default(2),
        );

        assert_eq!(
            audio.interleaved_samples(),
            vec![1.0, 10.0, 2.0, 20.0, 3.0, 30.0]
        );
        assert_eq!(audio.n_ch(), 2);
        assert_eq!(audio.len(), 3);
        assert_abs_diff_eq!(audio.sec(), 0.003);
    }

    #[test]
    fn channel_for_drawing_uses_before_clip_waveform_when_clipped() {
        let current = arr2(&[[0.0f32, 1.0, -1.0], [0.25, 0.5, 0.75]]);
        let before_clip = arr2(&[[0.0f32, 1.5, -1.5], [0.25, 2.0, -2.0]]);
        let audio = test_audio(
            current,
            GuardClippingResult::WavBeforeClip(before_clip.clone()),
            Array1::default(2),
        );

        let (channel, is_clipped) = audio.channel_for_drawing(1);

        assert!(is_clipped);
        assert_eq!(channel, before_clip.slice(s![1, ..]));
    }

    #[test]
    fn guard_clipping_gain_returns_only_limiter_gain_sequences() {
        let wavs = arr2(&[[0.0f32, 0.5, 1.0]]);
        let audio = test_audio(
            wavs.clone(),
            GuardClippingResult::GlobalGain((0.5, wavs.raw_dim())),
            Array1::default(1),
        );
        assert!(audio.guard_clipping_gain().is_none());

        let unity_gain = arr2(&[[1.0f32, 1.0, 1.0]]);
        let audio = test_audio(
            wavs.clone(),
            GuardClippingResult::GainSequence(unity_gain),
            Array1::default(1),
        );
        assert_eq!(
            audio.guard_clipping_gain().unwrap().into_owned(),
            Array2::from_elem((1, 1), 1.0)
        );

        let gain_sequence = arr2(&[[1.0f32, 0.5, 0.75]]);
        let audio = test_audio(
            wavs,
            GuardClippingResult::GainSequence(gain_sequence.clone()),
            Array1::default(1),
        );
        assert_eq!(audio.guard_clipping_gain().unwrap(), gain_sequence.view());
    }

    #[test]
    fn format_guard_clip_stats_reports_by_mode() {
        let wavs = arr2(&[[0.0f32, 0.5], [0.25, 0.75]]);
        let stats = Array1::from_vec(vec![
            GuardClippingStats::from_global_gain(0.5),
            GuardClippingStats::default(),
        ]);
        let audio = test_audio(
            wavs,
            GuardClippingResult::GlobalGain((0.5, Dim([2, 2]))),
            stats,
        );
        let format_non_empty = |(i_ch, stat): (isize, &GuardClippingStats)| {
            let stat = stat.to_string();
            (!stat.is_empty()).then_some((i_ch, stat))
        };

        assert_eq!(
            audio.format_guard_clip_stats(GuardClippingMode::Clip, format_non_empty),
            vec![(0, "-6.02 dB".to_string())]
        );
        assert_eq!(
            audio.format_guard_clip_stats(GuardClippingMode::ReduceGlobalLevel, format_non_empty),
            vec![(-1, "-6.02 dB".to_string())]
        );
    }
}
