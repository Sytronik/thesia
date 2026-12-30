mod spectrogram;
mod waveform;

use spectrogram::encode_spectrogram_tile;
pub use waveform::encode_waveform_tile;

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::atomic::{AtomicU64, Ordering};

use ndarray::ArrayView2;

pub const WAVEFORM_TILE_BINS: usize = 1024;
pub const SPECTROGRAM_TILE_SIZE: usize = 512;
const DEFAULT_WAVEFORM_CACHE_BUDGET_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
enum RenderTileKey {
    Waveform {
        id: usize,
        i_ch: usize,
        revision: u64,
        level: u32,
        i_tile: u32,
    },
}

struct CacheEntry {
    bytes: Vec<u8>,
    last_used: AtomicU64,
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRenderMetadata {
    pub waveform_revision: u64,
    pub spectrogram_revision: u64,
    pub sample_rate: u32,
    #[serde(rename = "numSamples")]
    pub n_samples: usize,
    pub duration_sec: f64,
    pub is_clipped: bool,
    pub spectrogram_width: usize,
    pub spectrogram_height: usize,
    #[serde(rename = "numWaveformTileBins")]
    pub n_waveform_tile_bins: usize,
    pub spectrogram_tile_size: usize,
}

pub struct RenderTileCache {
    entries: HashMap<RenderTileKey, CacheEntry>,
    n_bytes: usize,
    n_budget_bytes: usize,
    tick: AtomicU64,
    clock: u64,
    track_revisions: HashMap<usize, u64>,
    waveform_revision: u64,
    spectrogram_revision: u64,
    colormap_rgba: Vec<u8>,
}

impl Default for RenderTileCache {
    fn default() -> Self {
        Self::with_budget(DEFAULT_WAVEFORM_CACHE_BUDGET_BYTES)
    }
}

impl RenderTileCache {
    pub fn with_budget(n_budget_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            n_bytes: 0,
            n_budget_bytes,
            tick: AtomicU64::new(0),
            clock: 1,
            track_revisions: Default::default(),
            waveform_revision: 1,
            spectrogram_revision: 1,
            colormap_rgba: vec![0, 0, 0, 255, 255, 255, 255, 255],
        }
    }

    pub fn set_colormap(&mut self, colormap_rgba: Vec<u8>) {
        if colormap_rgba.len() >= 4 && colormap_rgba.len().is_multiple_of(4) {
            self.colormap_rgba = colormap_rgba;
        }
        self.invalidate_spectrogram();
    }

    fn tick_revision(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1).max(1);
        self.clock
    }

    pub(crate) fn edit_tracks(&mut self, changed: &[usize], removed: &[usize], global: bool) {
        let revision = self.tick_revision();
        for id in removed {
            self.track_revisions.remove(id);
        }
        for &id in changed {
            self.track_revisions.insert(id, revision);
        }
        if global {
            self.spectrogram_revision = revision;
        }
        self.entries
            .retain(|RenderTileKey::Waveform { id, .. }, entry| {
                if changed.contains(id) || removed.contains(id) {
                    self.n_bytes -= entry.bytes.len();
                    false
                } else {
                    true
                }
            });
    }
    fn revisions(&self, id: usize) -> (u64, u64) {
        let local = self.track_revisions.get(&id).copied().unwrap_or(0);
        (
            local.max(self.waveform_revision),
            local.max(self.spectrogram_revision),
        )
    }

    pub fn invalidate_waveform(&mut self) {
        self.waveform_revision = self.tick_revision();
        self.clear_tiles();
    }

    pub fn invalidate_spectrogram(&mut self) {
        self.spectrogram_revision = self.tick_revision();
    }

    pub fn invalidate_all(&mut self) {
        self.track_revisions.clear();
        self.invalidate_waveform();
        self.invalidate_spectrogram();
    }

    pub fn metadata(
        &self,
        id: usize,
        wav: &[f32],
        sample_rate: u32,
        duration_sec: f64,
        is_clipped: bool,
        spectrogram_shape: Option<(usize, usize)>,
    ) -> AudioRenderMetadata {
        let (spectrogram_height, spectrogram_width) = spectrogram_shape.unwrap_or_default();
        AudioRenderMetadata {
            waveform_revision: self.revisions(id).0,
            spectrogram_revision: self.revisions(id).1,
            sample_rate,
            n_samples: wav.len(),
            duration_sec,
            is_clipped,
            spectrogram_width,
            spectrogram_height,
            n_waveform_tile_bins: WAVEFORM_TILE_BINS,
            spectrogram_tile_size: SPECTROGRAM_TILE_SIZE,
        }
    }

    pub fn cached_waveform_tile(
        &self,
        id: usize,
        i_ch: usize,
        level: u32,
        i_tile: u32,
    ) -> (u64, Option<Vec<u8>>) {
        let revision = self.revisions(id).0;
        let key = RenderTileKey::Waveform {
            id,
            i_ch,
            revision,
            level,
            i_tile,
        };
        let cached = self.entries.get(&key).map(|entry| {
            entry.last_used.store(self.next_tick(), Ordering::Relaxed);
            entry.bytes.clone()
        });
        (revision, cached)
    }

    pub fn store_waveform_tile(
        &mut self,
        id: usize,
        i_ch: usize,
        revision: u64,
        level: u32,
        i_tile: u32,
        bytes: Vec<u8>,
    ) {
        if revision != self.revisions(id).0 {
            return;
        }

        self.insert(
            RenderTileKey::Waveform {
                id,
                i_ch,
                revision,
                level,
                i_tile,
            },
            bytes,
        );
    }

    pub fn spectrogram_tile(
        &self,
        id: usize,
        spectrogram: ArrayView2<'_, u16>,
        level_x: u32,
        level_y: u32,
        i_tile_x: u32,
        i_tile_y: u32,
    ) -> Vec<u8> {
        encode_spectrogram_tile(
            spectrogram,
            &self.colormap_rgba,
            self.revisions(id).1,
            level_x,
            level_y,
            i_tile_x,
            i_tile_y,
        )
    }

    fn insert(&mut self, key: RenderTileKey, bytes: Vec<u8>) {
        let byte_len = bytes.len();
        if let Some(entry) = self.entries.insert(
            key,
            CacheEntry {
                bytes,
                last_used: AtomicU64::new(self.next_tick()),
            },
        ) {
            self.n_bytes = self.n_bytes.saturating_sub(entry.bytes.len());
        }
        self.n_bytes += byte_len;
        self.evict();
    }

    fn evict(&mut self) {
        while self.n_bytes > self.n_budget_bytes {
            let Some(key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used.load(Ordering::Relaxed))
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            if let Some(entry) = self.entries.remove(&key) {
                self.n_bytes -= entry.bytes.len();
            }
        }
    }

    fn clear_tiles(&mut self) {
        self.entries.clear();
        self.entries.shrink_to_fit();
        self.n_bytes = 0;
    }

    fn next_tick(&self) -> u64 {
        self.tick.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }
}

#[cfg(test)]
mod tests {
    use ndarray::array;

    use super::*;

    #[test]
    fn tile_bytes_preserve_revision_headers_partial_bins_and_pixel_order() {
        let revision = 0x0102_0304_0506_0708u64;
        let waveform = encode_waveform_tile(&[-1., 0., 0.25], revision, 1, 0);
        let mut expected = revision.to_le_bytes().to_vec();
        expected.extend([2u32, 2, 0, 0].into_iter().flat_map(u32::to_le_bytes));
        expected.extend(
            [-1f32, 0., -0.5, 0.25, 0.25, 0.25]
                .into_iter()
                .flat_map(f32::to_le_bytes),
        );
        assert_eq!(waveform, expected);

        let spec = array![[0u16], [u16::MAX]];
        let colors = [1, 2, 3, 4, 5, 6, 7, 8];
        let pixels = encode_spectrogram_tile(spec.view(), &colors, revision, 0, 0, 0, 0);
        let mut expected = revision.to_le_bytes().to_vec();
        expected.extend(
            [1u32, 2, 0, 0, 0, 0, 0, 0]
                .into_iter()
                .flat_map(u32::to_le_bytes),
        );
        expected.extend([5, 6, 7, 8, 1, 2, 3, 4]);
        assert_eq!(pixels, expected);
    }

    #[test]
    fn waveform_tile_contains_min_max_and_representative() {
        let bytes = encode_waveform_tile(&[-1.0, 0.0, 0.5, 1.0], 3, 1, 0);
        let view = bytes.as_slice();
        assert_eq!(u32::from_le_bytes(view[8..12].try_into().unwrap()), 2);
        assert_eq!(f32::from_le_bytes(view[24..28].try_into().unwrap()), -1.0);
        assert_eq!(f32::from_le_bytes(view[28..32].try_into().unwrap()), 0.0);
        assert_eq!(f32::from_le_bytes(view[32..36].try_into().unwrap()), -0.5);
    }

    #[test]
    fn waveform_tile_handles_partial_last_tile() {
        let wav = vec![0.25; WAVEFORM_TILE_BINS + 1];
        let bytes = encode_waveform_tile(&wav, 1, 0, 1);
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 1);
    }

    #[test]
    fn waveform_tile_uses_large_bin_stats() {
        let wav: Vec<f32> = (0..64).map(|i| i as f32 - 32.0).collect();
        let bytes = encode_waveform_tile(&wav, 1, 6, 0);
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 1);
        assert_eq!(f32::from_le_bytes(bytes[24..28].try_into().unwrap()), -32.0);
        assert_eq!(f32::from_le_bytes(bytes[28..32].try_into().unwrap()), 31.0);
        assert_eq!(f32::from_le_bytes(bytes[32..36].try_into().unwrap()), -0.5);
    }

    #[test]
    fn spectrogram_tile_handles_lod_and_edges() {
        let spec = array![[0u16, u16::MAX], [u16::MAX, u16::MAX]];
        let colors = [0, 0, 0, 255, 255, 0, 0, 255];
        let bytes = encode_spectrogram_tile(spec.view(), &colors, 4, 1, 1, 0, 0);
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(bytes[12..16].try_into().unwrap()), 1);
        assert_eq!(&bytes[40..], &[255, 0, 0, 255]);
    }

    #[test]
    fn spectrogram_tile_handles_partial_last_tile() {
        let spec = ndarray::Array2::from_elem(
            (SPECTROGRAM_TILE_SIZE + 1, SPECTROGRAM_TILE_SIZE + 1),
            u16::MAX,
        );
        let colors = [0, 0, 0, 255, 255, 0, 0, 255];
        let bytes = encode_spectrogram_tile(spec.view(), &colors, 4, 0, 0, 1, 1);
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 5);
        assert_eq!(u32::from_le_bytes(bytes[12..16].try_into().unwrap()), 5);
        assert_eq!(u32::from_le_bytes(bytes[32..36].try_into().unwrap()), 508);
        assert_eq!(u32::from_le_bytes(bytes[36..40].try_into().unwrap()), 508);
        assert!(
            bytes[40..]
                .chunks_exact(4)
                .all(|pixel| pixel == [255, 0, 0, 255])
        );
    }

    #[test]
    fn spectrogram_tile_outputs_high_frequencies_first() {
        let spec = array![[0u16], [u16::MAX]];
        let colors = [0, 0, 0, 255, 255, 0, 0, 255];
        let bytes = encode_spectrogram_tile(spec.view(), &colors, 4, 0, 0, 0, 0);
        assert_eq!(&bytes[40..44], &[255, 0, 0, 255]);
        assert_eq!(&bytes[44..48], &[0, 0, 0, 255]);
    }

    #[test]
    fn cache_evicts_and_invalidates() {
        let mut cache = RenderTileCache::with_budget(24 + WAVEFORM_TILE_BINS * 12);
        let wav = vec![0.0; WAVEFORM_TILE_BINS * 2];
        let revision = cache.waveform_revision;
        let bytes_0 = encode_waveform_tile(&wav, revision, 0, 0);
        let bytes_1 = encode_waveform_tile(&wav, revision, 0, 1);
        cache.store_waveform_tile(1, 0, revision, 0, 0, bytes_0);
        cache.store_waveform_tile(1, 0, revision, 0, 1, bytes_1);
        assert_eq!(cache.entries.len(), 1);
        assert!(cache.n_bytes <= cache.n_budget_bytes);
        cache.invalidate_waveform();
        assert_eq!(cache.entries.len(), 0);
        assert!(cache.waveform_revision > revision);
    }

    #[test]
    fn cache_replaces_duplicate_waveform_tile_without_double_counting() {
        let mut cache = RenderTileCache::with_budget(usize::MAX);
        let revision = cache.waveform_revision;
        let wav = vec![0.0; WAVEFORM_TILE_BINS];
        let bytes = encode_waveform_tile(&wav, revision, 0, 0);

        cache.store_waveform_tile(1, 0, revision, 0, 0, bytes.clone());
        cache.store_waveform_tile(1, 0, revision, 0, 0, bytes.clone());

        assert_eq!(cache.entries.len(), 1);
        assert_eq!(cache.n_bytes, bytes.len());
    }

    #[test]
    fn cache_hit_updates_waveform_tile_lru_order() {
        let wav = vec![0.0; WAVEFORM_TILE_BINS * 3];
        let n_tile_bytes = encode_waveform_tile(&wav, 1, 0, 0).len();
        let mut cache = RenderTileCache::with_budget(n_tile_bytes * 2);
        let revision = cache.waveform_revision;

        for i_tile in 0..2 {
            let bytes = encode_waveform_tile(&wav, revision, 0, i_tile);
            cache.store_waveform_tile(1, 0, revision, 0, i_tile, bytes);
        }

        assert!(cache.cached_waveform_tile(1, 0, 0, 0).1.is_some());

        let bytes = encode_waveform_tile(&wav, revision, 0, 2);
        cache.store_waveform_tile(1, 0, revision, 0, 2, bytes);

        assert!(cache.cached_waveform_tile(1, 0, 0, 0).1.is_some());
        assert!(cache.cached_waveform_tile(1, 0, 0, 1).1.is_none());
        assert!(cache.cached_waveform_tile(1, 0, 0, 2).1.is_some());
    }

    #[test]
    fn cache_drops_waveform_tile_from_stale_revision() {
        let mut cache = RenderTileCache::default();
        let revision = cache.waveform_revision;
        let wav = vec![0.0; WAVEFORM_TILE_BINS];
        let bytes = encode_waveform_tile(&wav, revision, 0, 0);

        cache.invalidate_waveform();
        cache.store_waveform_tile(1, 0, revision, 0, 0, bytes);

        assert_eq!(cache.entries.len(), 0);
    }

    #[test]
    fn metadata_reports_clipped_waveform_and_dimensions() {
        let cache = RenderTileCache::default();
        let metadata = cache.metadata(0, &[0.0, 1.0], 48_000, 2.0 / 48_000.0, true, Some((2, 3)));
        assert!(metadata.is_clipped);
        assert_eq!(metadata.n_samples, 2);
        assert_eq!(metadata.spectrogram_height, 2);
        assert_eq!(metadata.spectrogram_width, 3);
    }
}
