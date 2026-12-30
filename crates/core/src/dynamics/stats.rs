use std::fmt::{self, Display};

use ebur128::{EbuR128, Mode as LoudnessMode};
use ndarray::RemoveAxis;
use ndarray::prelude::*;
use ndarray_stats::MaybeNan;
use num_traits::{AsPrimitive, Float};
use rayon::prelude::*;

use crate::array::Planes;
use crate::array::simd::{MinSIMD, abs_max, sum_squares};

use super::decibel::DeciBel;
use super::guardclipping::GuardClippingResult;

#[readonly::make]
#[derive(Clone, PartialEq)]
#[allow(non_snake_case)]
pub struct AudioStats {
    pub global_lufs: f64,
    pub rms_dB: f32,
    pub max_peak: f32,
    pub max_peak_dB: f32,
}

#[cfg(test)]
impl AudioStats {
    #[allow(non_snake_case)]
    pub(crate) fn new_for_test(
        global_lufs: f64,
        rms_dB: f32,
        max_peak: f32,
        max_peak_dB: f32,
    ) -> Self {
        Self {
            global_lufs,
            rms_dB,
            max_peak,
            max_peak_dB,
        }
    }
}

pub struct StatCalculator(EbuR128);

impl StatCalculator {
    pub fn new(n_channels: u32, sample_rate: u32) -> Self {
        let loudness_analyzer = EbuR128::new(n_channels, sample_rate, LoudnessMode::all()).unwrap();
        StatCalculator(loudness_analyzer)
    }

    pub fn change_parameters(&mut self, n_channels: u32, sample_rate: u32) {
        self.0.change_parameters(n_channels, sample_rate).unwrap();
    }

    pub fn calc(&mut self, wavs: ArrayView2<f32>) -> AudioStats {
        self.0.reset();
        let (global_lufs, mean_squared) = rayon::join(
            || {
                self.0.add_frames_planar_f32(&wavs.planes()).unwrap();
                self.0.loudness_global().unwrap()
            },
            || {
                let n_elements = wavs.len();
                wavs.axis_iter(Axis(0))
                    .into_par_iter()
                    .map(|x| sum_squares(x.as_slice().unwrap()))
                    .sum::<f32>()
                    / n_elements as f32
            },
        );

        #[allow(non_snake_case)]
        let rms_dB = mean_squared.dB_from_power_default();
        let max_peak = wavs.max_peak();
        #[allow(non_snake_case)]
        let max_peak_dB = max_peak.dB_from_amp_default();

        AudioStats {
            global_lufs,
            rms_dB,
            max_peak,
            max_peak_dB,
        }
    }
}

pub trait MaxPeak<A> {
    fn max_peak(&self) -> A;
}

impl<D> MaxPeak<f64> for ArrayRef<f64, D>
where
    D: Dimension,
{
    fn max_peak(&self) -> f64 {
        log::warn!("max_peak for f64 does not use SIMD!");
        self.iter().map(|x| x.abs()).reduce(f64::max).unwrap_or(0.)
    }
}

impl<D> MaxPeak<f32> for ArrayRef<f32, D>
where
    D: Dimension,
{
    fn max_peak(&self) -> f32 {
        self.as_slice().map(abs_max).unwrap_or(0.)
    }
}

#[derive(Clone, Default, PartialEq)]
#[allow(non_snake_case)]
pub struct GuardClippingStats {
    max_reduction_gain_dB: f32,
    n_reduced_samples: usize,
}

impl Display for GuardClippingStats {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.max_reduction_gain_dB == 0. {
            write!(f, "")
        } else if self.n_reduced_samples == 0 {
            write!(f, "{:.2} dB", self.max_reduction_gain_dB)
        } else {
            write!(
                f,
                "max {:.2} dB, total {} samples", // TODO: beter formatting
                self.max_reduction_gain_dB, self.n_reduced_samples
            )
        }
    }
}

impl GuardClippingStats {
    pub fn from_wav_before_clip<A, D>(wav_before_clip: &ArrayRef<A, D>) -> Self
    where
        A: Float + AsPrimitive<f32> + DeciBel,
        D: Dimension,
        ArrayRef<A, D>: MaxPeak<A>,
    {
        let max_peak = wav_before_clip.max_peak();
        if max_peak > A::one() {
            GuardClippingStats {
                max_reduction_gain_dB: max_peak.recip().dB_from_amp_default().as_(),
                n_reduced_samples: wav_before_clip
                    .iter()
                    .filter(|x| x.abs() > A::one())
                    .count(),
            }
        } else {
            Default::default()
        }
    }

    pub fn from_global_gain(gain: f32) -> Self {
        GuardClippingStats {
            max_reduction_gain_dB: gain.dB_from_amp_default(),
            n_reduced_samples: 0,
        }
    }

    pub fn from_gain_seq<A, D>(gain_seq: &ArrayRef<A, D>) -> Self
    where
        A: Float + MaybeNan + DeciBel + AsPrimitive<f32>,
        <A as MaybeNan>::NotNan: Ord,
        D: Dimension,
        ArrayRef<A, D>: MinSIMD<A, D>,
    {
        GuardClippingStats {
            max_reduction_gain_dB: gain_seq.min_simd().dB_from_amp_default().as_(),
            n_reduced_samples: gain_seq.iter().filter(|&&x| x != A::one()).count(),
        }
    }
}

impl<D: Dimension + RemoveAxis> From<&GuardClippingResult<D>>
    for Array<GuardClippingStats, D::Smaller>
{
    fn from(value: &GuardClippingResult<D>) -> Self {
        match value {
            GuardClippingResult::WavBeforeClip(before_clip) => {
                let raw_dim = before_clip.raw_dim();
                let vec = before_clip
                    .axis_iter(Axis(0))
                    .into_par_iter()
                    .map(|x| GuardClippingStats::from_wav_before_clip(&x))
                    .collect();
                Array::from_shape_vec(raw_dim.remove_axis(Axis(raw_dim.ndim() - 1)), vec).unwrap()
            }
            GuardClippingResult::GlobalGain((gain, raw_dim)) => Array::from_elem(
                raw_dim.remove_axis(Axis(raw_dim.ndim() - 1)),
                GuardClippingStats::from_global_gain(*gain),
            ),
            GuardClippingResult::GainSequence(gain_seq) => {
                let raw_dim = gain_seq.raw_dim();
                let vec = gain_seq
                    .axis_iter(Axis(0))
                    .into_par_iter()
                    .map(|x| GuardClippingStats::from_gain_seq(&x))
                    .collect();
                Array::from_shape_vec(raw_dim.remove_axis(Axis(raw_dim.ndim() - 1)), vec).unwrap()
            }
        }
    }
}

impl<D: Dimension + RemoveAxis> From<GuardClippingResult<D>>
    for Array<GuardClippingStats, D::Smaller>
{
    fn from(value: GuardClippingResult<D>) -> Self {
        (&value).into()
    }
}

#[cfg(test)]
mod tests {
    use approx::assert_abs_diff_eq;
    use ndarray::{Array1, Dim, arr1, arr2};

    use super::super::decibel::DeciBel;
    use super::super::guardclipping::GuardClippingResult;
    use super::*;

    #[test]
    fn guard_clipping_stats_describe_clipped_samples() {
        let clipped = arr1(&[-1.5f32, -1.0, 0.5, 2.0]);
        let stats = GuardClippingStats::from_wav_before_clip(&clipped);

        assert_eq!(stats.n_reduced_samples, 2);
        assert_abs_diff_eq!(
            stats.max_reduction_gain_dB,
            0.5f32.dB_from_amp_default(),
            epsilon = 1e-5
        );
        assert_eq!(stats.to_string(), "max -6.02 dB, total 2 samples");

        let unclipped = arr1(&[-1.0f32, 0.25, 1.0]);
        let stats = GuardClippingStats::from_wav_before_clip(&unclipped);
        assert!(stats == GuardClippingStats::default());
        assert_eq!(stats.to_string(), "");
    }

    #[test]
    fn guard_clipping_result_converts_to_channel_stats() {
        let before_clip =
            GuardClippingResult::WavBeforeClip(arr2(&[[0.0f32, 1.2, -0.5], [-2.0, 0.0, 1.0]]));
        let stats: Array1<GuardClippingStats> = (&before_clip).into();

        assert_eq!(stats.len(), 2);
        assert_eq!(stats[0].n_reduced_samples, 1);
        assert_eq!(stats[1].n_reduced_samples, 1);
        assert_abs_diff_eq!(
            stats[0].max_reduction_gain_dB,
            (1.0f32 / 1.2).dB_from_amp_default(),
            epsilon = 1e-5
        );
        assert_abs_diff_eq!(
            stats[1].max_reduction_gain_dB,
            0.5f32.dB_from_amp_default(),
            epsilon = 1e-5
        );

        let global_gain = GuardClippingResult::GlobalGain((0.5, Dim([2, 3])));
        let stats: Array1<GuardClippingStats> = (&global_gain).into();
        assert_eq!(stats.len(), 2);
        assert!(stats.iter().all(|stat| {
            stat.n_reduced_samples == 0
                && stat.to_string() == "-6.02 dB"
                && (stat.max_reduction_gain_dB - 0.5f32.dB_from_amp_default()).abs() < 1e-5
        }));

        let gain_sequence =
            GuardClippingResult::GainSequence(arr2(&[[1.0f32, 0.5, 1.0], [0.25, 1.0, 0.5]]));
        let stats: Array1<GuardClippingStats> = (&gain_sequence).into();
        assert_eq!(stats[0].n_reduced_samples, 1);
        assert_eq!(stats[1].n_reduced_samples, 2);
        assert_abs_diff_eq!(
            stats[1].max_reduction_gain_dB,
            0.25f32.dB_from_amp_default(),
            epsilon = 1e-5
        );
    }
}
