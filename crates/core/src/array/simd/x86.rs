use std::arch::x86_64::*;

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn find_min_max_avx2(slice: &[f32]) -> (f32, f32) {
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return (min_val, max_val);
    }

    // SAFETY: align_to is unsafe for the same reasons as in NEON.
    // __m256 requires 32-byte alignment.
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    for &val in prefix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        // v_chunk is __m256
        min_val = min_val.min(unsafe { _mm256_reduce_min_ps(v_chunk) });
        max_val = max_val.max(unsafe { _mm256_reduce_max_ps(v_chunk) });
    }

    for &val in suffix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    (min_val, max_val)
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn find_min_max_sse4(slice: &[f32]) -> (f32, f32) {
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return (min_val, max_val);
    }

    // SAFETY: align_to is unsafe for the same reasons as in NEON.
    // __m128 requires 16-byte alignment.
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    for &val in prefix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        // v_chunk is __m128
        min_val = min_val.min(unsafe { _mm_reduce_min_ps(v_chunk) });
        max_val = max_val.max(unsafe { _mm_reduce_max_ps(v_chunk) });
    }

    for &val in suffix {
        min_val = min_val.min(val);
        max_val = max_val.max(val);
    }

    (min_val, max_val)
}

// Helper functions for SSE4.1 and AVX2 reductions
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn _mm256_reduce_min_ps(v: __m256) -> f32 {
    let low = _mm256_extractf128_ps(v, 0);
    let high = _mm256_extractf128_ps(v, 1);
    let min1 = _mm_min_ps(low, high);
    unsafe { _mm_reduce_min_ps(min1) }
}

#[inline]
#[target_feature(enable = "avx2")]
unsafe fn _mm256_reduce_max_ps(v: __m256) -> f32 {
    let low = _mm256_extractf128_ps(v, 0);
    let high = _mm256_extractf128_ps(v, 1);
    let max1 = _mm_max_ps(low, high);
    unsafe { _mm_reduce_max_ps(max1) }
}

#[inline]
#[target_feature(enable = "sse4.1")]
unsafe fn _mm_reduce_min_ps(v: __m128) -> f32 {
    let shuf = _mm_movehdup_ps(v);
    let min1 = _mm_min_ps(v, shuf);
    let shuf2 = _mm_movehl_ps(min1, min1);
    let min2 = _mm_min_ps(min1, shuf2);
    _mm_cvtss_f32(min2)
}

#[inline]
#[target_feature(enable = "sse4.1")]
unsafe fn _mm_reduce_max_ps(v: __m128) -> f32 {
    let shuf = _mm_movehdup_ps(v);
    let max1 = _mm_max_ps(v, shuf);
    let shuf2 = _mm_movehl_ps(max1, max1);
    let max2 = _mm_max_ps(max1, shuf2);
    _mm_cvtss_f32(max2)
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn find_min_avx2(slice: &[f32]) -> f32 {
    let mut min_val = f32::INFINITY;

    if slice.is_empty() {
        return min_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    for &val in prefix {
        min_val = min_val.min(val);
    }

    for &v_chunk in middle {
        min_val = min_val.min(unsafe { _mm256_reduce_min_ps(v_chunk) });
    }

    for &val in suffix {
        min_val = min_val.min(val);
    }

    min_val
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn find_max_avx2(slice: &[f32]) -> f32 {
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return max_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    for &val in prefix {
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        max_val = max_val.max(unsafe { _mm256_reduce_max_ps(v_chunk) });
    }

    for &val in suffix {
        max_val = max_val.max(val);
    }

    max_val
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn find_min_sse4(slice: &[f32]) -> f32 {
    let mut min_val = f32::INFINITY;

    if slice.is_empty() {
        return min_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    for &val in prefix {
        min_val = min_val.min(val);
    }

    for &v_chunk in middle {
        min_val = min_val.min(unsafe { _mm_reduce_min_ps(v_chunk) });
    }

    for &val in suffix {
        min_val = min_val.min(val);
    }

    min_val
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn find_max_sse4(slice: &[f32]) -> f32 {
    let mut max_val = f32::NEG_INFINITY;

    if slice.is_empty() {
        return max_val;
    }

    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    for &val in prefix {
        max_val = max_val.max(val);
    }

    for &v_chunk in middle {
        max_val = max_val.max(unsafe { _mm_reduce_max_ps(v_chunk) });
    }

    for &val in suffix {
        max_val = max_val.max(val);
    }

    max_val
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn sum_avx2(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    for &val in prefix {
        sum += val;
    }

    let mut sum_vec = _mm256_setzero_ps();
    for &v_chunk in middle {
        sum_vec = _mm256_add_ps(sum_vec, v_chunk);
    }
    unsafe {
        sum += _mm256_reduce_add_ps(sum_vec);
    }

    for &val in suffix {
        sum += val;
    }

    sum
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn sum_sse4(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    for &val in prefix {
        sum += val;
    }

    let mut sum_vec = _mm_setzero_ps();
    for &v_chunk in middle {
        sum_vec = _mm_add_ps(sum_vec, v_chunk);
    }
    unsafe {
        sum += _mm_reduce_add_ps(sum_vec);
    }

    for &val in suffix {
        sum += val;
    }

    sum
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn sum_squares_avx2(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let mut c = 0.0f32; // Running compensation
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    // Handle prefix elements with Kahan summation
    for &val in prefix {
        let y = val * val - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }

    // Handle aligned elements using AVX2
    let mut sum_vec = _mm256_setzero_ps();
    let mut comp_vec = _mm256_setzero_ps();

    for &v_chunk in middle {
        let squared = _mm256_mul_ps(v_chunk, v_chunk);
        let y = _mm256_sub_ps(squared, comp_vec);
        let t = _mm256_add_ps(sum_vec, y);
        comp_vec = _mm256_sub_ps(_mm256_sub_ps(t, sum_vec), y);
        sum_vec = t;
    }
    // Reduce the vector sum
    unsafe {
        sum += _mm256_reduce_add_ps(sum_vec);
    }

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
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn sum_squares_sse4(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut sum = 0.0f32;
    let mut c = 0.0f32; // Running compensation
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    // Handle prefix elements with Kahan summation
    for &val in prefix {
        let y = val * val - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }

    // Handle aligned elements using SSE4
    let mut sum_vec = _mm_setzero_ps();
    let mut comp_vec = _mm_setzero_ps();

    for &v_chunk in middle {
        let squared = _mm_mul_ps(v_chunk, v_chunk);
        let y = _mm_sub_ps(squared, comp_vec);
        let t = _mm_add_ps(sum_vec, y);
        comp_vec = _mm_sub_ps(_mm_sub_ps(t, sum_vec), y);
        sum_vec = t;
    }
    // Reduce the vector sum
    unsafe {
        sum += _mm_reduce_add_ps(sum_vec);
    }

    // Handle suffix elements with Kahan summation
    for &val in suffix {
        let y = val * val - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }

    sum
}

// Helper function for SSE4.1 reduction
#[inline]
#[target_feature(enable = "sse4.1")]
unsafe fn _mm_reduce_add_ps(v: __m128) -> f32 {
    let shuf = _mm_movehdup_ps(v);
    let sum1 = _mm_add_ps(v, shuf);
    let shuf2 = _mm_movehl_ps(sum1, sum1);
    let sum2 = _mm_add_ps(sum1, shuf2);
    _mm_cvtss_f32(sum2)
}

// Helper function for AVX2 reduction
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn _mm256_reduce_add_ps(v: __m256) -> f32 {
    let low = _mm256_extractf128_ps(v, 0);
    let high = _mm256_extractf128_ps(v, 1);
    let sum1 = _mm_add_ps(low, high);
    unsafe { _mm_reduce_add_ps(sum1) }
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn abs_max_avx2(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut max_val = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m256>() };

    // Handle prefix elements
    for &val in prefix {
        max_val = max_val.max(val.abs());
    }

    // Handle aligned elements using AVX2
    let mut max_vec = _mm256_setzero_ps();
    for &v_chunk in middle {
        let abs = _mm256_andnot_ps(_mm256_set1_ps(-0.0), v_chunk); // Clear sign bit
        max_vec = _mm256_max_ps(max_vec, abs);
    }
    // Reduce the vector max
    max_val = max_val.max(unsafe { _mm256_reduce_max_ps(max_vec) });

    // Handle suffix elements
    for &val in suffix {
        max_val = max_val.max(val.abs());
    }

    max_val
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn abs_max_sse4(slice: &[f32]) -> f32 {
    if slice.is_empty() {
        return 0.0;
    }

    let mut max_val = 0.0f32;
    let (prefix, middle, suffix) = unsafe { slice.align_to::<__m128>() };

    // Handle prefix elements
    for &val in prefix {
        max_val = max_val.max(val.abs());
    }

    // Handle aligned elements using SSE4
    let mut max_vec = _mm_setzero_ps();
    for &v_chunk in middle {
        let abs = _mm_andnot_ps(_mm_set1_ps(-0.0), v_chunk); // Clear sign bit
        max_vec = _mm_max_ps(max_vec, abs);
    }
    // Reduce the vector max
    max_val = max_val.max(unsafe { _mm_reduce_max_ps(max_vec) });

    // Handle suffix elements
    for &val in suffix {
        max_val = max_val.max(val.abs());
    }

    max_val
}

#[inline]
#[target_feature(enable = "avx2")]
pub(super) unsafe fn scalar_mul_avx2(slice: &mut [f32], scalar: f32) {
    if slice.is_empty() {
        return;
    }

    let scalar_vec = _mm256_set1_ps(scalar);
    let (prefix, middle, suffix) = unsafe { slice.align_to_mut::<__m256>() };

    // Handle prefix elements
    for val in prefix {
        *val *= scalar;
    }

    // Handle aligned elements using AVX2
    for v_chunk in middle {
        *v_chunk = _mm256_mul_ps(*v_chunk, scalar_vec);
    }

    // Handle suffix elements
    for val in suffix {
        *val *= scalar;
    }
}

#[inline]
#[target_feature(enable = "sse4.1")]
pub(super) unsafe fn scalar_mul_sse4(slice: &mut [f32], scalar: f32) {
    if slice.is_empty() {
        return;
    }

    let scalar_vec = _mm_set1_ps(scalar);
    let (prefix, middle, suffix) = unsafe { slice.align_to_mut::<__m128>() };

    // Handle prefix elements
    for val in prefix {
        *val *= scalar;
    }

    // Handle aligned elements using SSE4
    for v_chunk in middle {
        *v_chunk = _mm_mul_ps(*v_chunk, scalar_vec);
    }

    // Handle suffix elements
    for val in suffix {
        *val *= scalar;
    }
}
