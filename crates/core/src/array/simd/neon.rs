use std::arch::aarch64::*;

#[inline]
pub(super) fn find_min_max_neon(slice: &[f32]) -> (f32, f32) {
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return (min_val, max_val);
    }

    // SAFETY: align_to is unsafe because it relies on the caller to ensure that
    // creating references to `float32x4_t` from the slice's memory is valid.
    // f32 is trivially transmutable to float32x4_t if the alignment and length are correct.
    // float32x4_t requires 16-byte alignment.
    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    for &val in prefix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        // v_chunk is float32x4_t
        unsafe {
            min_val = min_val.min(vminvq_f32(v_chunk));
            max_val = max_val.max(vmaxvq_f32(v_chunk));
        }
    }

    for &val in suffix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    (min_val, max_val)
}

#[inline]
pub(super) fn find_min_neon(slice: &[f32]) -> f32 {
    let mut min_val = f32::INFINITY;

    if slice.is_empty() {
        return min_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    for &val in prefix {
        min_val = min_val.min(val);
    }

    for &v_chunk in middle {
        unsafe {
            min_val = min_val.min(vminvq_f32(v_chunk));
        }
    }

    for &val in suffix {
        min_val = min_val.min(val);
    }

    min_val
}

#[inline]
pub(super) fn find_max_neon(slice: &[f32]) -> f32 {
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return max_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    for &val in prefix {
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        unsafe {
            max_val = max_val.max(vmaxvq_f32(v_chunk));
        }
    }

    for &val in suffix {
        max_val = max_val.max(val);
    }

    max_val
}

#[inline]
pub(super) fn sum_neon(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    for &val in prefix {
        sum += val;
    }

    let mut sum_vec = unsafe { vdupq_n_f32(0.0) };
    for &v_chunk in middle {
        unsafe {
            sum_vec = vaddq_f32(sum_vec, v_chunk);
        }
    }
    sum += unsafe { vaddvq_f32(sum_vec) };

    for &val in suffix {
        sum += val;
    }

    sum
}

#[inline]
pub(super) fn sum_squares_neon(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let mut c = 0.0f32; // Running compensation
    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    // Handle prefix elements with Kahan summation
    for &val in prefix {
        let y = val * val - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }

    // Handle aligned elements using NEON
    let mut sum_vec = unsafe { vdupq_n_f32(0.0) };
    let mut comp_vec = unsafe { vdupq_n_f32(0.0) };

    for &v_chunk in middle {
        unsafe {
            let squared = vmulq_f32(v_chunk, v_chunk);
            let y = vsubq_f32(squared, comp_vec);
            let t = vaddq_f32(sum_vec, y);
            comp_vec = vsubq_f32(vsubq_f32(t, sum_vec), y);
            sum_vec = t;
        }
    }
    // Reduce the vector sum
    sum += unsafe { vaddvq_f32(sum_vec) };

    // Handle suffix elements with Kahan summation
    for &val in suffix {
        let y = val * val - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }

    sum
}

#[inline]
pub(super) fn abs_max_neon(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut max_val = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<float32x4_t>() };

    // Handle prefix elements
    for &val in prefix {
        max_val = max_val.max(val.abs());
    }

    // Handle aligned elements using NEON
    let mut max_vec = unsafe { vdupq_n_f32(0.0) };
    for &v_chunk in middle {
        unsafe {
            let abs = vabsq_f32(v_chunk);
            max_vec = vmaxq_f32(max_vec, abs);
        }
    }
    // Reduce the vector max
    max_val = max_val.max(unsafe { vmaxvq_f32(max_vec) });

    // Handle suffix elements
    for &val in suffix {
        max_val = max_val.max(val.abs());
    }

    max_val
}

#[inline]
pub(super) fn scalar_mul_neon(slice: &mut [f32], scalar: f32) {
    if slice.is_empty() {
        return;
    }

    let scalar_vec = unsafe { vdupq_n_f32(scalar) };
    let (prefix, middle, suffix) = unsafe { slice.align_to_mut::<float32x4_t>() };

    // Handle prefix elements
    for val in prefix {
        *val *= scalar;
    }

    // Handle aligned elements using NEON
    for v_chunk in middle {
        unsafe {
            *v_chunk = vmulq_f32(*v_chunk, scalar_vec);
        }
    }

    // Handle suffix elements
    for val in suffix {
        *val *= scalar;
    }
}
