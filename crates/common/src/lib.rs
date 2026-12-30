// https://librosa.org/doc/0.8.0/_modules/librosa/filters.html#mel

use std::fmt::Debug;

use ndarray::ScalarOperand;
use ndarray::prelude::*;
use num_traits::{AsPrimitive, Float, NumAssignOps};
use serde::{Deserialize, Serialize};

#[allow(clippy::excessive_precision)]
pub const MEL_DIFF_2K_1K: f32 = 10.081880157308321; // from_hz(2000) - from_hz(1000)
pub const MIN_LOG_MEL: usize = 15;
const MIN_LOG_HZ: f64 = 1000.;
const LOGSTEP: f64 = 0.06875177742094912; // 6.4.ln() / 27.
const LINEARSCALE: f64 = 200. / 3.;

#[inline]
pub fn to_hz<A: Float + 'static>(mel: A) -> A
where
    f64: AsPrimitive<A>,
    usize: AsPrimitive<A>,
{
    let min_log_mel = MIN_LOG_MEL.as_();
    if mel < min_log_mel {
        LINEARSCALE.as_() * mel
    } else {
        MIN_LOG_HZ.as_() * (LOGSTEP.as_() * (mel - min_log_mel)).exp()
    }
}

#[inline]
pub fn from_hz<A: Float + 'static>(hz: A) -> A
where
    f64: AsPrimitive<A>,
    usize: AsPrimitive<A>,
{
    let min_log_hz = MIN_LOG_HZ.as_();
    if hz < min_log_hz {
        hz / LINEARSCALE.as_()
    } else {
        MIN_LOG_MEL.as_() + (hz / min_log_hz).ln() / LOGSTEP.as_()
    }
}

/// Returns size (n_fft / 2 + 1, n_mel_bands) array
pub fn mel_filterbanks<A>(
    sample_rate: u32,
    n_fft: usize,
    n_mel_bands: usize,
    fmin: A,
    fmax: Option<A>,
    do_norm: bool,
) -> Array2<A>
where
    A: Float + ScalarOperand + NumAssignOps + Sync + Send + Debug,
    f64: AsPrimitive<A>,
    usize: AsPrimitive<A>,
{
    debug_assert_eq!(n_fft % 2, 0);
    debug_assert_ne!(n_mel_bands, 0);
    let f_nyquist = ((sample_rate as f64) / 2.).as_();
    let fmax = if let Some(f) = fmax { f } else { f_nyquist };
    let n_freqs = n_fft / 2 + 1;

    let linear_freqs = Array::linspace(A::zero(), f_nyquist, n_freqs);
    let mut mel_freqs = Array::linspace(from_hz(fmin), from_hz(fmax), n_mel_bands + 2);
    mel_freqs.mapv_inplace(to_hz);

    let mut weights = Array2::<A>::zeros((n_mel_bands, n_freqs));
    for (i_m, mut w) in weights.axis_iter_mut(Axis(0)).enumerate() {
        for (i_f, &f) in linear_freqs.indexed_iter() {
            if f <= mel_freqs[i_m] {
                continue;
            } else if mel_freqs[i_m] < f && f < mel_freqs[i_m + 1] {
                w[i_f] = (f - mel_freqs[i_m]) / (mel_freqs[i_m + 1] - mel_freqs[i_m]);
            } else if f == mel_freqs[i_m + 1] {
                w[i_f] = A::one();
            } else if mel_freqs[i_m + 1] < f && f < mel_freqs[i_m + 2] {
                w[i_f] = (mel_freqs[i_m + 2] - f) / (mel_freqs[i_m + 2] - mel_freqs[i_m + 1]);
            } else {
                break;
            }
        }
        if do_norm {
            w /= w.sum().max(A::epsilon());
        }
    }
    weights.t().as_standard_layout().into_owned()
}

pub fn default_mel_filterbanks(sample_rate: u32, n_fft: usize) -> Array2<f32> {
    let mut n_mel_bands = (from_hz(sample_rate as f32 / 2.)
        / from_hz(sample_rate as f32 / n_fft as f32))
    .mul_add(2., -1.) as usize;
    n_mel_bands = n_mel_bands.min(n_fft / 2 + 1);

    loop {
        let mel_fb = mel_filterbanks(sample_rate, n_fft, n_mel_bands, 0f32, None, true);
        if mel_fb.sum_axis(Axis(0)).iter().all(|&x| x > 0.) {
            break mel_fb;
        }
        n_mel_bands -= 1;
    }
}

#[derive(Debug, PartialEq, Hash, Eq, Serialize, Deserialize, Clone, Copy)]
pub enum FreqScale {
    Linear,
    Mel,
}

impl FreqScale {
    #[inline]
    pub fn relative_freq_to_hz(&self, rel_freq: f32, hz_range: (f32, f32)) -> f32 {
        match self {
            FreqScale::Linear => (hz_range.1 - hz_range.0).mul_add(rel_freq, hz_range.0),
            FreqScale::Mel => {
                let mel_range = (from_hz(hz_range.0), from_hz(hz_range.1));
                to_hz((mel_range.1 - mel_range.0).mul_add(rel_freq, mel_range.0))
            }
        }
    }

    #[inline]
    pub fn hz_to_relative_freq(&self, hz: f32, hz_range: (f32, f32)) -> f32 {
        match self {
            FreqScale::Linear => (hz - hz_range.0) / (hz_range.1 - hz_range.0),
            FreqScale::Mel => {
                let mel_range = (from_hz(hz_range.0), from_hz(hz_range.1));
                (from_hz(hz) - mel_range.0) / (mel_range.1 - mel_range.0)
            }
        }
    }

    #[inline]
    fn ratio_to_max_freq(&self, hz: f32, sample_rate: u32) -> f32 {
        let half_sr = sample_rate as f32 / 2.;
        match self {
            FreqScale::Linear => hz / half_sr,
            FreqScale::Mel => from_hz(hz) / from_hz(half_sr),
        }
    }

    #[inline]
    pub fn hz_range_to_idx(
        &self,
        hz_range: (f32, f32),
        sample_rate: u32,
        n_freqs_or_mels: usize,
    ) -> (usize, usize) {
        if hz_range.0 >= hz_range.1 {
            return (0, 0);
        }
        let min_ratio = self.ratio_to_max_freq(hz_range.0, sample_rate);
        let max_ratio = self.ratio_to_max_freq(hz_range.1, sample_rate);
        let i_min = (min_ratio * n_freqs_or_mels as f32).floor().max(0.) as usize;
        let i_max = (max_ratio * n_freqs_or_mels as f32).ceil() as usize;

        (i_min, i_max)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use approx::assert_abs_diff_eq;

    #[test]
    fn mel_hz_convert() {
        assert_abs_diff_eq!(from_hz(100.), 1.5, epsilon = 1e-14);
        assert_abs_diff_eq!(from_hz(1100.), 16.38629404765444, epsilon = 1e-14);
        assert_abs_diff_eq!(to_hz(1.), 66.66666666666667, epsilon = 1e-14);
        assert_abs_diff_eq!(to_hz(16.), 1071.1702874944676, epsilon = 1e-14);
    }

    #[test]
    fn mel_works() {
        let (sr, n_fft, n_mel_bands) = (24000, 2048, 80);
        let mel0_answer = [
            0.0f64,
            0.07852016499598029,
            0.15704032999196058,
            0.23556049498794085,
            0.25,
            0.17147983500401973,
            0.09295967000803942,
            0.014439505012059144,
            0.0,
        ];
        let mel_fb = mel_filterbanks(sr, n_fft, n_mel_bands, 0f64, None, true);
        let mel_fb = mel_fb.t();
        assert_eq!(mel_fb.shape(), &[n_mel_bands, n_fft / 2 + 1]);

        let mel0_answer_iter = itertools::chain(
            mel0_answer,
            itertools::repeat_n(0., mel_fb.shape()[1] - mel0_answer.len()),
        );
        mel_fb
            .iter()
            .zip(mel0_answer_iter)
            .for_each(|(&x, y)| assert_abs_diff_eq!(x, y, epsilon = 1e-8));
    }

    #[test]
    fn mel_default_works() {
        for &sample_rate in &[
            400, 800, 1000, 2000, 4000, 8000, 16000, 24000, 44100, 48000, 88200, 96000,
        ] {
            for n_fft_exp in 5..15 {
                let n_fft = 2usize.pow(n_fft_exp);
                let mel_fb = default_mel_filterbanks(sample_rate, n_fft);
                assert!(
                    mel_fb.sum_axis(Axis(0)).iter().all(|&x| x > 0.),
                    "Empty mel filterbanks were found!\nsr: {}, n_fft: {}, n_mel_bands: {}",
                    sample_rate,
                    n_fft,
                    mel_fb.shape()[1]
                );
                if mel_fb.shape()[1] == mel_fb.shape()[0] {
                    continue;
                }
                let mel_fb_fail =
                    mel_filterbanks(sample_rate, n_fft, mel_fb.shape()[1] + 1, 0f32, None, true);
                assert!(
                    mel_fb_fail.sum_axis(Axis(0)).iter().any(|&x| x == 0.),
                    "More mel filterbanks are okay!\nsr: {}, n_fft: {}, n_mel_bands: {}",
                    sample_rate,
                    n_fft,
                    mel_fb_fail.shape()[1]
                );
            }
        }
    }
}
