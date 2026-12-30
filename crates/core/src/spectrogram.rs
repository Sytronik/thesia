use std::sync::Arc;

use identity_hash::IntMap;
use ndarray::prelude::*;
use rayon::prelude::*;
use realfft::{RealFftPlanner, RealToComplex};
use serde::{Deserialize, Serialize};

mod stft;
mod windows;

use self::windows::{WindowType, normalized_window};
use super::dynamics::decibel::DeciBelInplace;
use super::tuple_hasher::{TupleIntMap, TupleIntSet};
use stft::perform_stft;
use thesia_common::{self as mel, FreqScale};

const DEFAULT_WINTYPE: WindowType = WindowType::Hann;
// Mel analysis also allocates a dense filter bank sized by the FFT.
const MAX_FFT_SIZE: usize = 16_384;

type FramingParams = (usize, usize, usize); // hop, win, n_fft
type WinNfft = (usize, usize);
type SrNfft = (u32, usize);

#[derive(Clone, PartialEq, Eq, Hash)]
pub struct SrWinNfft {
    pub sample_rate: u32,
    pub win_length: usize,
    pub n_fft: usize,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpecSetting {
    #[serde(rename = "winMillisec")]
    pub win_ms: f64,
    pub t_overlap: u32,
    pub f_overlap: u32,
    pub freq_scale: FreqScale,
}

impl Default for SpecSetting {
    fn default() -> Self {
        Self::new()
    }
}

impl SpecSetting {
    pub const fn new() -> Self {
        Self {
            win_ms: 40.,
            t_overlap: 4,
            f_overlap: 1,
            freq_scale: FreqScale::Mel,
        }
    }

    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.win_ms.is_finite() && self.win_ms > 0.0,
            "Analysis window length must be finite and positive"
        );
        anyhow::ensure!(self.t_overlap > 0, "Time overlap must be positive");
        anyhow::ensure!(self.f_overlap > 0, "Frequency overlap must be positive");
        anyhow::ensure!(
            self.t_overlap as usize <= self.max_win_length(),
            "Analysis overlaps exceed the maximum FFT size of {MAX_FFT_SIZE} samples"
        );
        Ok(())
    }

    fn max_win_length(&self) -> usize {
        let limit = MAX_FFT_SIZE / self.f_overlap as usize;
        (limit + 1).next_power_of_two() / 2
    }

    #[inline]
    pub fn win_length(&self, sample_rate: u32) -> usize {
        self.hop_length(sample_rate) * self.t_overlap as usize
    }

    #[inline]
    pub fn hop_length(&self, sample_rate: u32) -> usize {
        let max_hop_length = self.max_win_length() / self.t_overlap as usize;
        let requested = (self.win_length_float(sample_rate) / self.t_overlap as f64).round();
        (requested as usize).clamp(1, max_hop_length)
    }

    #[inline]
    pub fn framing_params(&self, sample_rate: u32) -> FramingParams {
        let hop_length = self.hop_length(sample_rate);
        let win_length = self.win_length_from_hop_length(hop_length);
        let n_fft = self.n_fft_from_win_length(win_length);
        (hop_length, win_length, n_fft)
    }

    #[inline]
    pub fn sr_win_nfft(&self, sample_rate: u32) -> SrWinNfft {
        let win_length = self.win_length(sample_rate);
        let n_fft = self.n_fft_from_win_length(win_length);
        SrWinNfft {
            sample_rate,
            win_length,
            n_fft,
        }
    }

    #[inline]
    fn win_length_from_hop_length(&self, hop_length: usize) -> usize {
        hop_length * self.t_overlap as usize
    }

    #[inline]
    fn win_length_float(&self, sample_rate: u32) -> f64 {
        self.win_ms * sample_rate as f64 / 1000.
    }

    #[inline]
    fn n_fft_from_win_length(&self, win_length: usize) -> usize {
        win_length.next_power_of_two() * self.f_overlap as usize
    }
}

pub struct SpectrogramAnalyzer {
    windows: TupleIntMap<WinNfft, Array1<f32>>,
    fft_modules: IntMap<usize, Arc<dyn RealToComplex<f32>>>,
    mel_fbs: TupleIntMap<SrNfft, Array2<f32>>,
}

impl SpectrogramAnalyzer {
    pub fn new() -> Self {
        SpectrogramAnalyzer {
            windows: TupleIntMap::with_capacity_and_hasher(1, Default::default()),
            fft_modules: IntMap::with_capacity_and_hasher(1, Default::default()),
            mel_fbs: TupleIntMap::with_capacity_and_hasher(1, Default::default()),
        }
    }

    pub fn prepare(&mut self, params: &TupleIntSet<SrWinNfft>, freq_scale: FreqScale) {
        let mut real_fft_planner = RealFftPlanner::<f32>::new();
        let new_windows: Vec<_> = params
            .par_iter()
            .filter_map(|param| {
                let k = (param.win_length, param.n_fft);
                if !self.windows.contains_key(&k) {
                    let v = normalized_window(DEFAULT_WINTYPE, param.win_length, param.n_fft);
                    Some((k, v))
                } else {
                    None
                }
            })
            .collect();
        self.windows.extend(new_windows);
        for param in params.iter() {
            self.fft_modules
                .entry(param.n_fft)
                .or_insert_with(|| real_fft_planner.plan_fft_forward(param.n_fft));
        }
        if let FreqScale::Mel = freq_scale {
            let new_mel_fbs: Vec<_> = params
                .par_iter()
                .filter_map(|param| {
                    let k = (param.sample_rate, param.n_fft);
                    if !self.mel_fbs.contains_key(&k) {
                        let v = mel::default_mel_filterbanks(param.sample_rate, param.n_fft);
                        Some((k, v))
                    } else {
                        None
                    }
                })
                .collect();
            self.mel_fbs.extend(new_mel_fbs);
        } else {
            self.mel_fbs.clear();
            self.mel_fbs.shrink_to_fit();
        }
    }

    pub fn retain(&mut self, params: &TupleIntSet<SrWinNfft>, freq_scale: FreqScale) {
        self.windows.retain(|&(win_length, n_fft), _| {
            params
                .iter()
                .any(|param| win_length == param.win_length && n_fft == param.n_fft)
        });
        if self.windows.capacity() > 2 * self.windows.len() {
            self.windows.shrink_to(1);
        }

        self.fft_modules
            .retain(|&n_fft, _| params.iter().any(|param| n_fft == param.n_fft));
        if self.fft_modules.capacity() > 2 * self.fft_modules.len() {
            self.fft_modules.shrink_to(1);
        }

        if freq_scale == FreqScale::Mel {
            self.mel_fbs.retain(|&(sr, n_fft), _| {
                params
                    .iter()
                    .any(|param| sr == param.sample_rate && n_fft == param.n_fft)
            });
            if self.mel_fbs.capacity() > 2 * self.mel_fbs.len() {
                self.mel_fbs.shrink_to(1);
            }
        } else {
            self.mel_fbs.clear();
            self.mel_fbs.shrink_to_fit();
        }
    }

    pub fn analyze(
        &self,
        wav: &ArrayRef1<f32>,
        sample_rate: u32,
        setting: &SpecSetting,
        parallel: bool,
    ) -> Array2<f32> {
        let (hop_length, win_length, n_fft) = setting.framing_params(sample_rate);
        let window = self.window(win_length, n_fft);
        let fft_module = self.fft_module(n_fft);
        let stft = perform_stft(
            wav, win_length, hop_length, n_fft, window, fft_module, parallel,
        );
        let mut linspec = stft.mapv(|x| x.norm());
        match setting.freq_scale {
            FreqScale::Linear => {
                linspec.dB_from_amp_inplace_default();
                linspec
            }
            FreqScale::Mel => {
                let mut melspec = linspec.dot(&self.mel_filterbanks(sample_rate, n_fft));
                melspec.dB_from_amp_inplace_default();
                melspec
            }
        }
    }

    fn window(&'_ self, win_length: usize, n_fft: usize) -> CowArray<'_, f32, Ix1> {
        self.windows.get(&(win_length, n_fft)).map_or_else(
            || {
                eprintln!(
                    "AnalysisParamManager hasn't prepare a window for ({}, {})!",
                    win_length, n_fft
                );
                normalized_window(DEFAULT_WINTYPE, win_length, n_fft).into()
            },
            |a| a.view().into(),
        )
    }

    fn fft_module(&self, n_fft: usize) -> Arc<dyn RealToComplex<f32>> {
        self.fft_modules.get(&n_fft).map_or_else(
            || {
                eprintln!(
                    "AnalysisParamManager hasn't prepare a fft module for n_fft {}!",
                    n_fft
                );
                let mut real_fft_planner = RealFftPlanner::<f32>::new();
                real_fft_planner.plan_fft_forward(n_fft)
            },
            |m| Arc::clone(m),
        )
    }

    fn mel_filterbanks(&'_ self, sample_rate: u32, n_fft: usize) -> CowArray<'_, f32, Ix2> {
        self.mel_fbs.get(&(sample_rate, n_fft)).map_or_else(
            || {
                eprintln!(
                    "AnalysisParamManager hasn't prepare a mel filterbank for ({}, {})!",
                    sample_rate, n_fft
                );
                mel::default_mel_filterbanks(sample_rate, n_fft).into()
            },
            |a| a.view().into(),
        )
    }
}

#[allow(non_snake_case)]
pub fn convert_spectrogram_to_img(
    spec: &ArrayRef2<f32>,
    i_freq_range: (usize, usize),
    dB_range: (f32, f32),
    colormap_length: Option<u32>,
) -> Array2<u16> {
    // spec: T x F
    // return: image with F x T
    let (i_freq_start, i_freq_end) = i_freq_range;
    let dB_span = dB_range.1 - dB_range.0;
    let width = spec.shape()[0];
    let height = i_freq_end - i_freq_start;
    if dB_range.0 == dB_range.1 && dB_range.1 == f32::NEG_INFINITY {
        return Array2::zeros((height, width));
    }
    assert!(dB_range.0.is_finite());
    let min_value =
        colormap_length.map_or(1, |l| ((u16::MAX as f64 / l as f64).round() as u16).max(1));
    let u16_span = (u16::MAX - min_value) as f32;
    Array2::from_shape_fn((height, width), |(i_row, i_frame)| {
        let i_freq = i_freq_start + i_row;
        if i_freq < spec.raw_dim()[1] {
            let zero_to_one = (spec[[i_frame, i_freq]] - dB_range.0) / dB_span;
            let u16_min_to_max = zero_to_one * u16_span + min_value as f32;
            u16_min_to_max.round().clamp(0., u16::MAX as f32) as u16
        } else {
            0
        }
    })
}

#[cfg(test)]
mod tests {
    use ndarray::array;

    use super::*;

    #[test]
    fn framing_caps_fft_size_after_rounding_and_frequency_overlap() {
        let setting = SpecSetting {
            win_ms: 1_000_000.,
            t_overlap: 3,
            f_overlap: 3,
            ..SpecSetting::default()
        };
        setting.validate().unwrap();

        for sample_rate in [8_000, 48_000, 192_000] {
            let (hop, window, fft) = setting.framing_params(sample_rate);
            let cached = setting.sr_win_nfft(sample_rate);
            assert_eq!(window, hop * 3);
            assert_eq!(window, cached.win_length);
            assert_eq!(fft, cached.n_fft);
            assert_eq!(fft, 12_288);
        }

        let invalid = SpecSetting {
            t_overlap: 4_097,
            ..setting
        };
        assert!(invalid.validate().is_err());
    }

    #[test]
    #[allow(non_snake_case)]
    fn spectrogram_to_img_transposes_and_clamps_dB_values() {
        let spec = array![[-100.0f32, -50.0, 0.0], [100.0, -200.0, -25.0]];
        let img = convert_spectrogram_to_img(&spec.view(), (0, 4), (-100.0, 0.0), Some(4));

        assert_eq!(img.shape(), &[4, 2]);
        assert_eq!(img[[0, 0]], 16_384);
        assert_eq!(img[[0, 1]], u16::MAX);
        assert_eq!(img[[1, 0]], 40_960);
        assert_eq!(img[[1, 1]], 0);
        assert_eq!(img[[2, 0]], u16::MAX);
        assert_eq!(img[[2, 1]], 53_247);
        assert_eq!(img[[3, 0]], 0);
        assert_eq!(img[[3, 1]], 0);
    }
}
