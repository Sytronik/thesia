use approx::abs_diff_ne;
use chrono::naive::NaiveTime;
use thesia_common::{self as mel, FreqScale};

use super::AxisMarkers;
use super::labels::{convert_hz_to_label, format_ticklabel};

const POSSIBLE_TEN_UNITS: [u32; 4] = [10, 20, 50, 100];

pub fn _calc_time_axis_markers(
    start_sec: f64,
    end_sec: f64,
    tick_unit: f64,
    label_interval: u32,
    max_sec: f64,
) -> AxisMarkers {
    let first_unit = (start_sec / tick_unit).ceil() as u32;
    // The label just before start_sec (at negative coordinate) should be drawn.
    let first_unit = first_unit.saturating_sub(label_interval);
    let last_unit = (end_sec / tick_unit).ceil() as u32;
    let label_unit = tick_unit * label_interval as f64;
    let (hms_format, hms_display) = if max_sec > 3599. {
        ("%H:%M:%S", "hh:mm:ss")
    } else if max_sec > 59. {
        ("%M:%S", "mm:ss")
    } else {
        ("%S", "ss")
    };
    let (milli_format, n_mod, milli_display);
    if label_unit > 0.999 {
        milli_format = "";
        milli_display = "";
        n_mod = 1;
    } else {
        milli_format = "%.3f";
        if label_unit > 0.099 {
            n_mod = 100;
            milli_display = ".x";
        } else if label_unit > 0.009 {
            n_mod = 10;
            milli_display = ".xx";
        } else {
            n_mod = 1;
            milli_display = ".xxx";
        };
    }

    let time_format = format!("{}{}", hms_format, milli_format);
    let elem_format_display = (i32::MIN as f32, format!("{}{}", hms_display, milli_display));
    (first_unit..last_unit)
        .map(|unit| {
            let sec = unit as f64 * tick_unit;
            let x = ((sec - start_sec) / (end_sec - start_sec)) as f32;
            if unit % label_interval > 0 {
                return (x, String::new());
            }
            let sec_floor = sec.floor() as u32;
            let milli = (sec * 1000.).floor() as u32 - (sec_floor * 1000);
            let sec_u32 = sec_floor + milli / 1000;
            let milli = milli - milli / 1000 * 1000;
            let nano = if milli_format.is_empty() {
                0
            } else {
                milli / n_mod * n_mod * 1_000_000
            };
            let mut s = NaiveTime::from_num_seconds_from_midnight_opt(sec_u32, nano)
                .unwrap()
                .format(&time_format)
                .to_string();
            if time_format.starts_with("%S") && sec_u32 < 10 {
                s = s.replacen('0', "", 1);
            }
            if milli_format.is_empty() {
                (x, s)
            } else {
                (x, s.trim_end_matches('0').trim_end_matches('.').into())
            }
        })
        .chain(Some(elem_format_display))
        .collect()
}

pub(super) fn _calc_freq_axis_markers(
    hz_range: (f32, f32),
    freq_scale: FreqScale,
    max_num_ticks: u32,
    _max_num_labels: u32,
) -> AxisMarkers {
    // TODO: max_num_labels
    fn coarse_band(fine_band: f32) -> f32 {
        if fine_band <= 100. {
            100.
        } else if fine_band <= 200. {
            200.
        } else if fine_band <= 500. {
            500.
        } else {
            (fine_band / 1000.).ceil() * 1000.
        }
    }

    let mut result = Vec::with_capacity(max_num_ticks as usize);
    result.push((1., convert_hz_to_label(hz_range.0)));

    if max_num_ticks >= 3 {
        match freq_scale {
            FreqScale::Mel if hz_range.1 > 1000. => {
                let (min_mel, max_mel) = (mel::from_hz(hz_range.0), mel::from_hz(hz_range.1));
                let mel_interval = max_mel - min_mel;
                let mel_to_pos = |m| (max_mel - m) / mel_interval;
                let mel_1k = mel::MIN_LOG_MEL as f32;
                let fine_band_mel = mel_interval / (max_num_ticks as f32 - 1.);
                if hz_range.0 < 1000. {
                    let fine_band = mel::to_hz(fine_band_mel);
                    if max_num_ticks >= 4 && fine_band_mel <= mel_1k / 2. {
                        // divide [min, 1kHz] region
                        let band = coarse_band(fine_band);
                        let mut freq = band;
                        let max_minus_band = fine_band.mul_add(-0.66, 1000.);
                        while freq < max_minus_band {
                            if freq > fine_band.mul_add(0.66, hz_range.0) {
                                result.push((
                                    mel_to_pos(mel::from_hz(freq)),
                                    convert_hz_to_label(freq),
                                ));
                            }
                            freq += band;
                        }
                    }
                    if hz_range.0 > fine_band * 0.33 && 1000. <= fine_band.mul_add(0.66, hz_range.0)
                    {
                        result.pop();
                    }
                    result.push((mel_to_pos(mel_1k), convert_hz_to_label(1000.)));
                }
                if max_num_ticks as usize - result.len() > 1 {
                    // divide [1kHz, max] region
                    let ratio_step =
                        2u32.pow((fine_band_mel / mel::MEL_DIFF_2K_1K).ceil().max(1.) as u32);
                    let mut freq = ratio_step as f32 * 1000.;
                    let mut mel_f = mel::from_hz(freq);
                    let max_mel_minus_band = max_mel - fine_band_mel * 0.66;
                    while mel_f < max_mel_minus_band {
                        if mel_f > fine_band_mel.mul_add(0.66, min_mel) {
                            result.push((mel_to_pos(mel_f), convert_hz_to_label(freq)));
                        }
                        freq *= ratio_step as f32;
                        mel_f = mel::from_hz(freq);
                    }
                }
            }
            _ => {
                let hz_interval = hz_range.1 - hz_range.0;
                let fine_band = hz_interval / (max_num_ticks as f32 - 1.);
                let band = coarse_band(fine_band);
                let mut freq = band;
                while freq < fine_band.mul_add(-0.66, hz_range.1) {
                    if freq > fine_band.mul_add(0.66, hz_range.0) {
                        result.push(((hz_range.1 - freq) / hz_interval, convert_hz_to_label(freq)));
                    }
                    freq += band;
                }
            }
        }
    }

    result.push((0., convert_hz_to_label(hz_range.1)));
    result
}

pub(super) fn _calc_amp_axis_markers(
    max_num_ticks: u32,
    max_num_labels: u32,
    amp_range: (f32, f32),
) -> AxisMarkers {
    debug_assert!(amp_range.1 > amp_range.0);
    debug_assert!(max_num_ticks >= 3);
    if abs_diff_ne!(amp_range.0, -amp_range.1) {
        unimplemented!()
    }
    if max_num_ticks % 2 != 1 {
        unimplemented!()
    }
    let n_ticks_half = (max_num_ticks - 1) / 2;

    // (0., str(amp_range.1)) ~ (1., str(0))
    let half_axis_to_amp0 = calc_linear_axis(0., amp_range.1, n_ticks_half + 1); // amp_range.1 ~ 0
    let half_len = half_axis_to_amp0.len();

    // (1., str(0)) ~ (0., str(amp_range.1))
    let half_axis_from_amp0: Vec<_> = omit_labels_from_linear_axis(
        half_axis_to_amp0.into_iter().rev(),
        half_len,
        max_num_labels,
    )
    .collect();

    // (0., str(amp_range.1)) ~ (0.5, str(0))
    let positive_half_axis = half_axis_from_amp0
        .iter()
        .rev()
        .map(|(y, s)| (y / 2., s.clone()));

    // (0.5, str(0)) ~ (1., str(amp_range.0))
    let negative_half_axis = half_axis_from_amp0.iter().skip(1).map(|(y, s)| {
        let y = 1. - y / 2.;
        let s = if s.is_empty() {
            String::new()
        } else {
            format!("-{}", s)
        };
        (y, s)
    });

    positive_half_axis.chain(negative_half_axis).collect()
}

#[allow(non_snake_case)]
pub(super) fn _calc_dB_axis_markers(
    max_num_ticks: u32,
    max_num_labels: u32,
    dB_range: (f32, f32),
) -> AxisMarkers {
    if dB_range.0.is_nan() || dB_range.1.is_nan() {
        return AxisMarkers::new();
    }
    if dB_range.0 == dB_range.1 {
        return vec![(1., format_ticklabel(dB_range.1, None))];
    }
    debug_assert!(max_num_ticks >= 2);
    let axis = calc_linear_axis(dB_range.0, dB_range.1, max_num_ticks);
    let len = axis.len();
    omit_labels_from_linear_axis(axis.into_iter(), len, max_num_labels).collect()
}

fn calc_linear_axis(min: f32, max: f32, max_num_ticks: u32) -> AxisMarkers {
    if max_num_ticks == 2 || min == f32::NEG_INFINITY || max == f32::INFINITY {
        return vec![
            (0., format_ticklabel(max, None)),
            (1., format_ticklabel(min, None)),
        ];
    }
    let raw_unit = (max - min) / (max_num_ticks - 1) as f32;
    let mut unit_exponent = raw_unit.log10().floor() as i32;
    let (ten_unit, unit, min_i, max_i) = POSSIBLE_TEN_UNITS
        .iter()
        .find_map(|&x| {
            let unit = x as f32 * 10f32.powi(unit_exponent - 1);
            let min_i = (min / unit).ceil() as i32;
            let max_i = (max / unit).floor() as i32;
            (max_i + 1 - min_i <= max_num_ticks as i32).then_some((x, unit, min_i, max_i))
        })
        .unwrap();
    if ten_unit == 100 {
        unit_exponent += 1;
    }
    (min_i..=max_i)
        .rev()
        .map(|i| {
            let value = i as f32 * unit;
            let y_ratio = (max - value) / (max - min);
            (y_ratio, format_ticklabel(value, unit_exponent))
        })
        .collect()
}

fn omit_labels_from_linear_axis<Y>(
    iter: impl DoubleEndedIterator<Item = (Y, String)> + ExactSizeIterator,
    len: usize,
    max_num_labels: u32,
) -> impl DoubleEndedIterator<Item = (Y, String)> + ExactSizeIterator {
    let n_mod = len.div_ceil(max_num_labels as usize);
    iter.enumerate().map(move |(i, (y, s))| -> (Y, String) {
        if i % n_mod == 0 && (len - 1 - i) >= n_mod || i == len - 1 {
            (y, s)
        } else {
            (y, String::new())
        }
    })
}
