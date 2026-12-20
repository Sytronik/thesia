mod labels;
mod markers;

use serde_wasm_bindgen::{from_value, to_value};
use thesia_common::FreqScale;
use wasm_bindgen::prelude::*;

use markers::{
    _calc_amp_axis_markers, _calc_dB_axis_markers, _calc_freq_axis_markers, _calc_time_axis_markers,
};

pub type AxisMarkers = Vec<(f32, String)>;

#[wasm_bindgen(js_name = calcTimeAxisMarkers)]
pub fn calc_time_axis_markers(
    start_sec: f64,
    end_sec: f64,
    tick_unit: f64,
    label_interval: u32,
    max_sec: f64,
) -> JsValue {
    assert!(start_sec <= end_sec);
    assert!(label_interval > 0);

    to_value(&_calc_time_axis_markers(
        start_sec,
        end_sec,
        tick_unit,
        label_interval,
        max_sec,
    ))
    .unwrap()
}

#[wasm_bindgen(js_name = calcFreqAxisMarkers)]
pub fn calc_freq_axis_markers(
    hz_range_min: f32,
    hz_range_max: f32,
    freq_scale: JsValue,
    max_num_ticks: u32,
    max_num_labels: u32,
    max_track_hz: f32,
) -> JsValue {
    assert_axis_params(max_num_ticks, max_num_labels);
    assert!(hz_range_min < hz_range_max);

    let hz_range = (hz_range_min, hz_range_max.min(max_track_hz));
    let freq_scale = from_value(freq_scale).unwrap();
    to_value(&_calc_freq_axis_markers(
        hz_range,
        freq_scale,
        max_num_ticks,
        max_num_labels,
    ))
    .unwrap()
}

#[wasm_bindgen(js_name = calcAmpAxisMarkers)]
pub fn calc_amp_axis_markers(
    max_num_ticks: u32,
    max_num_labels: u32,
    amp_range_min: f32,
    amp_range_max: f32,
) -> JsValue {
    assert_axis_params(max_num_ticks, max_num_labels);
    assert!(amp_range_min < amp_range_max);

    let amp_range = (amp_range_min, amp_range_max);
    to_value(&_calc_amp_axis_markers(
        max_num_ticks,
        max_num_labels,
        amp_range,
    ))
    .unwrap()
}

#[allow(non_snake_case)]
#[wasm_bindgen(js_name = calcDbAxisMarkers)]
pub fn calc_dB_axis_markers(
    max_num_ticks: u32,
    max_num_labels: u32,
    dB_range_min: f32,
    dB_range_max: f32,
) -> JsValue {
    assert_axis_params(max_num_ticks, max_num_labels);
    assert!(dB_range_min <= dB_range_max);

    let dB_range = (dB_range_min, dB_range_max);
    to_value(&_calc_dB_axis_markers(
        max_num_ticks,
        max_num_labels,
        dB_range,
    ))
    .unwrap()
}

#[wasm_bindgen(js_name = freqPosToHz)]
pub fn convert_freq_pos_to_hz(
    freq_scale: JsValue,
    y: f32,
    height: u32,
    hz_range_min: f32,
    hz_range_max: f32,
    max_track_hz: f32,
) -> f32 {
    assert!(height >= 1);

    let hz_range = (hz_range_min, hz_range_max.min(max_track_hz));
    let rel_freq = 1. - y / height as f32;
    from_value::<FreqScale>(freq_scale)
        .unwrap()
        .relative_freq_to_hz(rel_freq, hz_range)
}

#[wasm_bindgen(js_name = freqHzToPos)]
pub fn convert_freq_hz_to_pos(
    freq_scale: JsValue,
    hz: f32,
    height: u32,
    hz_range_min: f32,
    hz_range_max: f32,
    max_track_hz: f32,
) -> f32 {
    assert!(height >= 1);

    let hz_range = (hz_range_min, hz_range_max.min(max_track_hz));
    let rel_freq = from_value::<FreqScale>(freq_scale)
        .unwrap()
        .hz_to_relative_freq(hz, hz_range);
    (1. - rel_freq) * height as f32
}

#[inline]
fn assert_axis_params(max_num_ticks: u32, max_num_labels: u32) {
    assert!(max_num_ticks >= 2);
    assert!(max_num_labels >= 2);
    assert!(max_num_ticks >= max_num_labels);
}

#[cfg(test)]
mod tests {
    use super::labels::*;
    use super::*;

    use approx::assert_abs_diff_eq;
    use thesia_common as mel;

    fn assert_axis_eq(a: &[(f32, String)], b: &[(f32, &str)]) {
        a.iter().zip(b).for_each(|((y0, s0), (y1, s1))| {
            assert_abs_diff_eq!(*y0, *y1);
            assert_eq!(s0, s1);
        });
    }

    #[test]
    fn sec_to_label_floor_works() {
        assert_eq!(convert_sec_to_label(1.999), "00:00:01.999");
        assert_eq!(convert_sec_to_label(1.9991), "00:00:01.999");
        assert_eq!(convert_sec_to_label(1.9999), "00:00:01.999");
        assert_eq!(convert_sec_to_label(2.0 - f64::EPSILON), "00:00:01.999");
        assert_eq!(convert_sec_to_label(2.0), "00:00:02.000");
        assert_eq!(convert_sec_to_label(2.0 + f64::EPSILON), "00:00:02.000");
    }

    #[test]
    fn time_axis_works() {
        dbg!(_calc_time_axis_markers(1.999, 2.0015, 0.0005, 1, 59.));
        assert_axis_eq(
            &_calc_time_axis_markers(1.999, 2.0015, 0.0005, 1, 59.),
            &[
                (-0.2, "1.998"),
                (0.0, "1.999"),
                (0.2, "1.999"),
                (0.4, "2"),
                (0.6, "2"),
                (0.8, "2.001"),
                (i32::MIN as f32, "ss.xxx"),
            ],
        );
        assert_axis_eq(
            &_calc_time_axis_markers(1.999, 2.001, 0.001, 1, 60.),
            &[
                (-0.5, "00:01.998"),
                (0.0, "00:01.999"),
                (0.5, "00:02"),
                (i32::MIN as f32, "mm:ss.xxx"),
            ],
        );
    }

    #[test]
    fn freq_axis_works() {
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Linear, 2, 2),
            &[(1., "0"), (0., "12k")],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Linear, 8, 8),
            &[
                (1., "0"),
                (5. / 6., "2k"),
                (4. / 6., "4k"),
                (3. / 6., "6k"),
                (2. / 6., "8k"),
                (1. / 6., "10k"),
                (0., "12k"),
            ],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Linear, 24, 24)[..3],
            &[(1., "0"), (11. / 12., "1k"), (10. / 12., "2k")],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Linear, 25, 25)[..3],
            &[(1., "0"), (23. / 24., "500"), (22. / 24., "1k")],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 11025.), FreqScale::Linear, 24, 24)[20..],
            &[
                (1. - 10000. / 11025., "10k"),
                (1. - 10500. / 11025., "10.5k"),
                (0., "11.025k"),
            ],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Mel, 2, 2),
            &[(1., "0"), (0., "12k")],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Mel, 3, 3),
            &[
                (1., "0"),
                (1. - mel::MIN_LOG_MEL as f32 / mel::from_hz(12000.), "1k"),
                (0., "12k"),
            ],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 1500.), FreqScale::Mel, 4, 4),
            &[
                (1., "0"),
                (1. - mel::from_hz(500.) / mel::from_hz(1500.), "500"),
                (1. - mel::MIN_LOG_MEL as f32 / mel::from_hz(1500.), "1k"),
                (0., "1.5k"),
            ],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 12000.), FreqScale::Mel, 8, 8),
            &[
                (1., "0"),
                (1. - mel::from_hz(500.) / mel::from_hz(12000.), "500"),
                (1. - mel::MIN_LOG_MEL as f32 / mel::from_hz(12000.), "1k"),
                (1. - mel::from_hz(2000.) / mel::from_hz(12000.), "2k"),
                (1. - mel::from_hz(4000.) / mel::from_hz(12000.), "4k"),
                (1. - mel::from_hz(8000.) / mel::from_hz(12000.), "8k"),
                (0., "12k"),
            ],
        );
        assert_axis_eq(
            &_calc_freq_axis_markers((0., 48000.), FreqScale::Mel, 6, 6),
            &[
                (1., "0"),
                (1. - mel::MIN_LOG_MEL as f32 / mel::from_hz(48000.), "1k"),
                (1. - mel::from_hz(4000.) / mel::from_hz(48000.), "4k"),
                (1. - mel::from_hz(16000.) / mel::from_hz(48000.), "16k"),
                (0., "48k"),
            ],
        );
    }

    #[test]
    #[allow(non_snake_case)]
    fn dB_axis_works() {
        assert_axis_eq(
            &_calc_dB_axis_markers(2, 2, (-100., 0.)),
            &[(0., "0"), (1., "-100")],
        );
        assert_axis_eq(
            &_calc_dB_axis_markers(3, 3, (-12., 0.)),
            &[(0., "0"), (-5. / -12., "-5"), (-10. / -12., "-10")],
        );
        assert_axis_eq(
            &_calc_dB_axis_markers(3, 3, (-2., -1.1)),
            &[((-1.5 + 1.1) / (-2. + 1.1), "-1.5"), (1., "-2.0")],
        );
        assert_axis_eq(
            &_calc_dB_axis_markers(2, 2, (f32::NEG_INFINITY, f32::NEG_INFINITY)),
            &[(1., "-∞")],
        );
        assert_axis_eq(
            &_calc_dB_axis_markers(2, 2, (-360., -360.)),
            &[(1., "-360")],
        );
    }

    #[test]
    fn time_and_frequency_labels_parse_expected_forms() {
        assert_abs_diff_eq!(_convert_time_label_to_sec("2.125").unwrap(), 2.125);
        assert_abs_diff_eq!(_convert_time_label_to_sec("1:02.5").unwrap(), 62.5);
        assert_abs_diff_eq!(_convert_time_label_to_sec("01:02:03.25").unwrap(), 3723.25);
        assert!(_convert_time_label_to_sec("1:2:3:4").is_err());

        assert_abs_diff_eq!(_convert_freq_label_to_hz("500").unwrap(), 500.0);
        assert_abs_diff_eq!(_convert_freq_label_to_hz("1k").unwrap(), 1000.0);
        assert_abs_diff_eq!(_convert_freq_label_to_hz("1K5").unwrap(), 1500.0);
        assert_abs_diff_eq!(_convert_freq_label_to_hz("10.5k").unwrap(), 10_500.0);
        assert!(_convert_freq_label_to_hz("k1").is_err());
        assert!(_convert_freq_label_to_hz("-1").is_err());
        assert!(_convert_freq_label_to_hz("1kK").is_err());
    }

    #[test]
    fn amp_axis_works() {
        assert_axis_eq(
            &_calc_amp_axis_markers(5, 3, (-1.0, 1.0)),
            &[
                (0.0, "1.0"),
                (0.25, "0.5"),
                (0.5, "0"),
                (0.75, "-0.5"),
                (1.0, "-1.0"),
            ],
        );
    }

    #[test]
    fn tooltip_labels_follow_axis_formatting() {
        assert_eq!(format_time_axis_tooltip(62.125, "mm:ss.xxx"), "01:02.125");
        assert_eq!(format_time_axis_tooltip(2., "ss.xxx"), "2.000");
        assert_eq!(format_time_axis_tooltip(2.1, "ss.xx"), "2.10");
        assert_eq!(format_frequency_axis_tooltip(12_345., 10.), "12.35k");
        assert_eq!(format_frequency_axis_tooltip(440.25, 0.1), "440.2");
        assert_eq!(
            format_linear_axis_tooltip(0.0012, 0.0001, 0.001, 9),
            "1.2e-3"
        );
        assert_eq!(format_linear_axis_tooltip(1.234, 0.01, 0.1, 9), "1.23");
        assert_eq!(
            format_linear_axis_tooltip(f64::NEG_INFINITY, 1., f64::NAN, 9),
            "-∞"
        );
        assert_eq!(format_number_label(-12.345, 2), "-12.35");
        assert_eq!(format_number_label(0., 2), "0.00");
        assert_eq!(format_number_label(f64::NEG_INFINITY, 2), "-∞");
    }
}
