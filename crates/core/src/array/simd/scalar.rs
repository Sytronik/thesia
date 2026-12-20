use itertools::Itertools;

#[inline]
pub(super) fn find_min_max_scalar(slice: &[f32]) -> (f32, f32) {
    let (min, max) = slice.iter().minmax().into_option().unwrap();
    (*min, *max)
}

#[inline]
pub(super) fn find_min_scalar(slice: &[f32]) -> f32 {
    slice.iter().fold(f32::INFINITY, |a, &b| a.min(b))
}

#[inline]
pub(super) fn find_max_scalar(slice: &[f32]) -> f32 {
    slice.iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b))
}

#[inline]
pub(super) fn sum_scalar(slice: &[f32]) -> f32 {
    slice.iter().sum()
}

#[inline]
pub(super) fn sum_squares_scalar(slice: &[f32]) -> f32 {
    // Use Kahan summation for better numerical stability
    let mut sum = 0.0f32;
    let mut c = 0.0f32; // Running compensation for lost low-order bits

    for &x in slice {
        let y = x * x - c; // Subtract the compensation
        let t = sum + y; // Add to sum
        c = (t - sum) - y; // New compensation
        sum = t;
    }
    sum
}

#[inline]
pub(super) fn abs_max_scalar(slice: &[f32]) -> f32 {
    slice.iter().map(|x| x.abs()).fold(0.0, |a, b| a.max(b))
}

#[inline]
pub(super) fn scalar_mul_scalar(slice: &mut [f32], scalar: f32) {
    for val in slice {
        *val *= scalar;
    }
}
