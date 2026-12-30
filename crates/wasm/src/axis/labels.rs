use std::str::FromStr;

use chrono::naive::NaiveTime;
use num_traits::Zero;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = secondsToLabel)]
pub fn convert_sec_to_label(sec: f64) -> String {
    let sec_floor = sec.floor() as u32;
    let milli = (sec.mul_add(1000., -((sec_floor * 1000) as f64))).floor() as u32;
    let sec_u32 = sec_floor + milli / 1000;
    let milli = milli - milli / 1000 * 1000;
    let nano: u32 = milli * 1_000_000;
    NaiveTime::from_num_seconds_from_midnight_opt(sec_u32, nano)
        .unwrap()
        .format("%H:%M:%S%.3f")
        .to_string()
}

#[wasm_bindgen(js_name = timeLabelToSeconds)]
pub fn convert_time_label_to_sec(label: &str) -> Result<f64, JsValue> {
    _convert_time_label_to_sec(label).map_err(|e| JsValue::from_str(&e.to_string()))
}

pub fn _convert_time_label_to_sec(label: &str) -> Result<f64, <f64 as FromStr>::Err> {
    let split: Vec<_> = label.trim().rsplit(":").collect();
    let mut parsed = split[0].parse::<f64>();
    match split.len() {
        1 => parsed,
        2..=3 => {
            for (i_part, split_item) in split.iter().enumerate().skip(1) {
                parsed = parsed.and_then(|sec| {
                    split_item
                        .parse::<u32>()
                        .map(|x| 60f64.powi(i_part as i32).mul_add(x as f64, sec))
                        .or_else(|_| "err".parse::<f64>())
                });
            }
            parsed
        }
        _ => "err".parse(),
    }
}

#[wasm_bindgen(js_name = hzToLabel)]
pub fn convert_hz_to_label(freq: f32) -> String {
    let freq = freq.round().max(0.);
    let freq_int = freq as usize;
    if uses_kilo_unit(freq) {
        if freq_int.is_multiple_of(1000) {
            format!("{}k", freq_int / 1000)
        } else if freq_int.is_multiple_of(100) {
            format!("{:.1}k", freq / 1000.)
        } else if freq_int.is_multiple_of(10) {
            format!("{:.2}k", freq / 1000.)
        } else {
            format!("{:.3}k", freq / 1000.)
        }
    } else {
        format!("{}", freq_int)
    }
}

fn uses_kilo_unit(freq: f32) -> bool {
    freq.round() >= 1000.
}

#[wasm_bindgen(js_name = freqLabelToHz)]
pub fn convert_freq_label_to_hz(label: &str) -> Result<f32, JsValue> {
    _convert_freq_label_to_hz(label).map_err(|e| JsValue::from_str(&e.to_string()))
}

pub(super) fn _convert_freq_label_to_hz(label: &str) -> Result<f32, <f32 as FromStr>::Err> {
    let label = label.trim();
    if label.starts_with("k")
        || label.starts_with("-k")
        || label.starts_with("K")
        || label.starts_with("-K")
        || label.starts_with(".")
        || (label.contains("k") && label.contains("K"))
    {
        return "k".parse(); // Error
    }
    let parsed = if let Some(khz) = label.strip_suffix("k").or_else(|| label.strip_suffix("K")) {
        khz.parse().map(|x: f32| x * 1000.)
    } else if (label.contains("k") || label.contains("K")) && !label.contains(".") {
        label
            .replace("k", ".")
            .replace("K", ".")
            .parse()
            .map(|x: f32| x * 1000.)
    } else {
        label.parse()
    };
    parsed.and_then(|x| if x >= 0. { Ok(x) } else { "err".parse() })
}

pub(super) fn format_ticklabel(value: f32, unit_exponent: impl Into<Option<i32>>) -> String {
    if value.is_zero() {
        return "0".into();
    }
    if !value.is_finite() {
        return format_non_finite_float(value as f64);
    }
    let exponent = value.abs().log10().floor() as i32;
    match unit_exponent.into() {
        Some(unit_exponent) => {
            let rounded = (value * 10f32.powi(-unit_exponent)).round() * 10f32.powi(unit_exponent);
            let n_effs = (exponent - unit_exponent).max(0) as usize;
            if uses_scientific_notation(exponent, Some(unit_exponent)) {
                format!("{:.*e}", n_effs, rounded)
            } else {
                format!("{:.*}", (-unit_exponent).max(0) as usize, rounded)
            }
        }
        None => {
            if uses_scientific_notation(exponent, None) {
                format!("{:e}", value)
            } else {
                format!("{}", value)
            }
        }
    }
}

fn format_non_finite_float(value: f64) -> String {
    if value == f64::INFINITY {
        "+∞".into()
    } else if value == f64::NEG_INFINITY {
        "-∞".into()
    } else {
        "nan".into()
    }
}

#[wasm_bindgen(js_name = formatNumberLabel)]
pub fn format_number_label(value: f64, n_fraction_digits: usize) -> String {
    if value.is_finite() {
        format!("{value:.n_fraction_digits$}")
    } else {
        format_non_finite_float(value)
    }
}

fn uses_scientific_notation(exponent: i32, unit_exponent: Option<i32>) -> bool {
    exponent <= -3 || exponent > 3 && unit_exponent.is_none_or(|unit_exponent| unit_exponent > 0)
}

fn fraction_digits_for_resolution(resolution: f64, max_n_fraction_digits: u32) -> usize {
    if !resolution.is_finite() || resolution <= 0. {
        return 0;
    }
    ((-resolution.log10()).ceil().max(0.) as usize).min(max_n_fraction_digits as usize)
}

fn normalize_tooltip_zero(value: f64, n_fraction_digits: usize) -> f64 {
    if value.abs() < 0.5 * 10f64.powi(-(n_fraction_digits as i32)) {
        0.
    } else {
        value
    }
}

#[wasm_bindgen(js_name = formatLinearAxisTooltip)]
pub fn format_linear_axis_tooltip(
    value: f64,
    resolution: f64,
    tick_unit: f64,
    max_n_fraction_digits: u32,
) -> String {
    let n_fraction_digits = fraction_digits_for_resolution(resolution, max_n_fraction_digits);
    let value = normalize_tooltip_zero(value, n_fraction_digits);
    if value == 0. || !value.is_finite() {
        return format_ticklabel(value as f32, None);
    }

    let value_exponent = value.abs().log10().floor() as i32;
    let tick_unit_exponent =
        (tick_unit.is_finite() && tick_unit > 0.).then(|| tick_unit.log10().floor() as i32);
    if uses_scientific_notation(value_exponent, tick_unit_exponent) {
        let resolution_exponent = if resolution.is_finite() && resolution > 0. {
            resolution.log10().floor() as i32
        } else {
            value_exponent
        };
        let n_significant_fraction_digits = (value_exponent - resolution_exponent)
            .max(0)
            .min(max_n_fraction_digits as i32) as usize;
        format!("{:.*e}", n_significant_fraction_digits, value)
    } else {
        format!("{:.*}", n_fraction_digits, value)
    }
}

#[wasm_bindgen(js_name = formatFrequencyAxisTooltip)]
pub fn format_frequency_axis_tooltip(hz: f64, resolution_hz: f64) -> String {
    let use_kilo = uses_kilo_unit(hz as f32);
    let scale = if use_kilo { 1000. } else { 1. };
    let n_fraction_digits = fraction_digits_for_resolution(resolution_hz / scale, 6);
    let value = normalize_tooltip_zero(hz / scale, n_fraction_digits);
    format!(
        "{:.*}{}",
        n_fraction_digits,
        value,
        if use_kilo { "k" } else { "" }
    )
}

#[wasm_bindgen(js_name = formatTimeAxisTooltip)]
pub fn format_time_axis_tooltip(sec: f64, format_display: &str) -> String {
    let n_fraction_digits = format_display
        .split_once('.')
        .map_or(0, |(_, fraction)| fraction.len());
    let scale = 10u64.pow(n_fraction_digits as u32);
    let n_rounded_units = (sec.max(0.) * scale as f64).round() as u64;
    let whole_sec = n_rounded_units / scale;
    let fraction = n_rounded_units - whole_sec * scale;
    let seconds = whole_sec % 60;
    let minutes = whole_sec / 60 % 60;
    let hours = whole_sec / 3600;
    let fraction_label = if n_fraction_digits > 0 {
        format!(".{fraction:0n_fraction_digits$}")
    } else {
        String::new()
    };

    if format_display.starts_with("hh:") {
        format!("{hours:02}:{minutes:02}:{seconds:02}{fraction_label}")
    } else if format_display.starts_with("mm:") {
        let total_minutes = whole_sec / 60;
        format!("{total_minutes:02}:{seconds:02}{fraction_label}")
    } else {
        format!("{seconds}{fraction_label}")
    }
}
