//! Limiter Implementation motivated by https://signalsmith-audio.co.uk/writing/2022/limiter/

use identity_hash::IntMap;
use ndarray::prelude::*;
use num_traits::{Float, NumAssignOps, NumOps};
use rayon::prelude::*;

use super::envelope::{BoxStackFilter, PeakHold};

#[derive(Clone)]
#[readonly::make]
pub struct ExponentialRelease<A> {
    pub n_release_samples: A,
    pub initial_value: A,
    release_slew: A,
    output: A,
}

impl<A: Float + NumOps + NumAssignOps> ExponentialRelease<A> {
    pub fn new(n_release_samples: A) -> Self {
        ExponentialRelease::with_initial_value(n_release_samples, A::one())
    }

    pub fn with_initial_value(n_release_samples: A, initial_value: A) -> Self {
        ExponentialRelease {
            n_release_samples,
            initial_value,
            release_slew: (n_release_samples + A::one()).recip(),
            output: initial_value,
        }
    }

    #[inline]
    pub fn reset(&mut self) {
        self.output = self.initial_value;
    }

    pub fn step(&mut self, input: A) -> A {
        let output = input.min((input - self.output).mul_add(self.release_slew, self.output));
        self.output = output;
        output
    }
}

#[derive(Clone)]
#[readonly::make]
pub struct PerfectLimiter {
    pub threshold: f64,
    attack: usize,
    peakhold: PeakHold<f64>,
    release: ExponentialRelease<f64>,
    smoother: BoxStackFilter<f64>,
    /// buffer of interleaved samples
    buffer: Array2<f64>,
    i_buf: usize,
}

impl PerfectLimiter {
    pub fn new(
        sample_rate: u32,
        threshold: f64,
        attack_ms: f64,
        hold_ms: f64,
        release_ms: f64,
    ) -> Self {
        debug_assert!(threshold > f32::EPSILON as f64);
        debug_assert!(attack_ms >= 0.);
        debug_assert!(hold_ms >= 0.);
        debug_assert!(release_ms >= 0.);
        let ms_to_samples = |x: f64| x * sample_rate as f64 / 1000.;
        let attack = ms_to_samples(attack_ms).round() as usize;
        let mut smoother = BoxStackFilter::with_n_layers(attack, 3);
        smoother.reset(1.);
        PerfectLimiter {
            threshold,
            attack,
            peakhold: PeakHold::new(sample_rate, attack_ms + hold_ms),
            release: ExponentialRelease::new(ms_to_samples(release_ms)),
            smoother,
            buffer: Array2::zeros((attack, 0)),
            i_buf: 0,
        }
    }

    #[inline]
    pub fn with_default(sample_rate: u32) -> Self {
        Self::new(sample_rate, 1., 5., 15., 40.)
    }

    pub fn reset(&mut self, n_channels: usize) {
        self.peakhold.reset_default();
        self.release.reset();
        self.smoother.reset(1.);
        self.buffer = Array2::zeros((self.attack, n_channels));
    }

    /// process one sample, and returns (delayed_output, gain)
    pub fn _step(&mut self, frame: &ArrayRef1<f32>) -> (Array1<f32>, f32) {
        let mut delayed = self.buffer.slice(s![self.i_buf, ..]).to_owned();
        let gain = self.calc_gain(frame);
        azip!((y in &mut self.buffer.slice_mut(s![self.i_buf, ..]), x in frame) *y = *x as f64);
        self.i_buf = (self.i_buf + 1) % self.buffer.shape()[0];
        // println!("i={} d={} g={}", value, delayed, gain);
        delayed *= gain;
        for &y in &delayed {
            debug_assert!(-1. - (f32::EPSILON as f64) < y && y < 1. + (f32::EPSILON as f64));
        }
        let out = delayed
            .into_iter()
            .map(|y| y.clamp(-1., 1.) as f32)
            .collect();
        (out, gain as f32)
    }

    /// apply limiter to wav inplace , return gain array. parallel over channel axis (=Axis(0))
    pub fn process_inplace(&mut self, wavs: &mut ArrayRef2<f32>) -> Array1<f32> {
        self.reset(0);

        let zero = Array1::zeros(wavs.shape()[0]);
        let attack = self.attack;
        let gain_seq: Array1<_> = itertools::chain(
            wavs.lanes(Axis(0)),
            itertools::repeat_n(zero.view(), attack),
        )
        .map(|x| self.calc_gain(&x))
        .skip(attack)
        .collect();

        wavs.axis_iter_mut(Axis(0))
            .into_par_iter()
            .for_each(|mut ch| {
                for (x, &gain) in ch.iter_mut().zip(&gain_seq) {
                    let y = *x as f64 * gain;
                    debug_assert!(
                        -1. - (f32::EPSILON as f64) < y && y < 1. + (f32::EPSILON as f64)
                    );
                    *x = y.clamp(-1., 1.) as f32;
                }
            });
        gain_seq.mapv(|x| x as f32)
    }

    /// apply limiter to wav, return (output, gain array)
    #[inline]
    pub fn _process(&mut self, wavs: &ArrayRef2<f32>) -> (Array2<f32>, Array1<f32>) {
        let mut out = wavs.to_owned();
        let gain_seq = self.process_inplace(&mut out);
        (out, gain_seq)
    }

    fn calc_gain(&mut self, frame: &ArrayRef1<f32>) -> f64 {
        // max abs over all channels
        let v_abs = frame.iter().map(|x| x.abs()).reduce(f32::max).unwrap() as f64;
        let raw_gain = if v_abs > self.threshold {
            self.threshold / (v_abs + f64::EPSILON)
        } else {
            1.
        };
        let peak_holded = -self.peakhold.step(-raw_gain);
        let peak_holded_released = self.release.step(peak_holded);
        self.smoother.step(peak_holded_released).min(1.)
    }

    #[inline]
    pub fn _n_latency_samples(&self) -> usize {
        self.attack
    }

    #[inline]
    pub fn _n_hold_samples(&self) -> usize {
        self.peakhold.hold_length() - self.attack
    }

    #[inline]
    pub fn _n_release_samples(&self) -> f64 {
        self.release.n_release_samples
    }
}

pub struct LimiterManager(IntMap<u32, PerfectLimiter>);

impl LimiterManager {
    pub fn new() -> Self {
        LimiterManager(Default::default())
    }

    pub fn get_or_insert(&mut self, sample_rate: u32) -> &mut PerfectLimiter {
        self.0
            .entry(sample_rate)
            .or_insert_with(|| PerfectLimiter::with_default(sample_rate))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::open_audio_file;

    #[test]
    fn limiter_works() {
        let path = "../../samples/sample_48k.wav";
        let (mut wavs, format_info) = open_audio_file(path).unwrap();
        let n_frames = wavs.ncols();
        assert_eq!(wavs.nrows(), 1);
        assert_eq!(format_info.sample_rate, 48_000);
        let mut limiter = PerfectLimiter::new(format_info.sample_rate, 1., 5., 15., 40.);
        wavs *= 8.;
        let gain_seq = limiter.process_inplace(&mut wavs);
        assert_eq!(gain_seq.len(), n_frames);
        assert!(gain_seq.iter().any(|&gain| gain < 1.));
        assert!(
            gain_seq.iter().all(|x| (0.0..=1.0).contains(x)),
            "cnt of gain>1: {}, cnt of gain<0: {}",
            gain_seq.iter().filter(|&&x| x > 1.).count(),
            gain_seq.iter().filter(|&&x| x < 0.).count(),
        );

        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: format_info.sample_rate,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut bytes, spec).unwrap();
        for &sample in &wavs {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();

        bytes.set_position(0);
        let mut reader = hound::WavReader::new(bytes).unwrap();
        assert_eq!(reader.spec(), spec);
        assert_eq!(reader.duration() as usize, n_frames);
        let mut peak = 0.0_f32;
        for (actual, &expected) in reader.samples::<f32>().zip(&wavs) {
            let actual = actual.unwrap();
            assert_eq!(actual, expected);
            assert!(actual.abs() <= 1.);
            peak = peak.max(actual.abs());
        }
        assert!(peak > 0.9);
    }
}
