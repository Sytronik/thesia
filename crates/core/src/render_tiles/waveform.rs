use super::WAVEFORM_TILE_BINS;
use crate::array::simd::{find_min_max, sum as simd_sum};

const WAVEFORM_SIMD_MIN_MAX_THRESHOLD: usize = 32;

pub fn encode_waveform_tile(wav: &[f32], revision: u64, level: u32, tile_index: u32) -> Vec<u8> {
    let samples_per_bin = 1usize.checked_shl(level).unwrap_or(usize::MAX);
    let tile_samples = WAVEFORM_TILE_BINS.saturating_mul(samples_per_bin);
    let start = (tile_index as usize).saturating_mul(tile_samples);
    let end = wav.len().min(start.saturating_add(tile_samples));
    let bin_count = if start >= end {
        0
    } else {
        (end - start).div_ceil(samples_per_bin)
    };

    let mut bytes = Vec::with_capacity(24 + bin_count * 12);
    bytes.extend_from_slice(&revision.to_le_bytes());
    bytes.extend_from_slice(&(bin_count as u32).to_le_bytes());
    bytes.extend_from_slice(&(samples_per_bin.min(u32::MAX as usize) as u32).to_le_bytes());
    bytes.extend_from_slice(&tile_index.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    for bin in 0..bin_count {
        let bin_start = start + bin * samples_per_bin;
        let bin_end = end.min(bin_start.saturating_add(samples_per_bin));
        let slice = &wav[bin_start..bin_end];
        let (min, max, representative) = waveform_bin_stats(slice);
        bytes.extend_from_slice(&min.to_le_bytes());
        bytes.extend_from_slice(&max.to_le_bytes());
        bytes.extend_from_slice(&representative.to_le_bytes());
    }
    bytes
}

fn waveform_bin_stats(slice: &[f32]) -> (f32, f32, f32) {
    debug_assert!(!slice.is_empty());

    if slice.len() >= WAVEFORM_SIMD_MIN_MAX_THRESHOLD {
        let (min, max) = find_min_max(slice);
        let sum = simd_sum(slice);
        return (min, max, sum / slice.len() as f32);
    }

    let mut min = f32::INFINITY;
    let mut max = f32::NEG_INFINITY;
    let mut sum = 0.0;
    for &sample in slice {
        min = min.min(sample);
        max = max.max(sample);
        sum += sample;
    }
    (min, max, sum / slice.len() as f32)
}
