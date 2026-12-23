#[cfg(all(
    feature = "desktop-blas",
    any(target_os = "macos", target_os = "linux", target_os = "windows")
))]
extern crate blas_src;

mod contracts;
pub use contracts::*;
mod analyzer;
mod array;
mod audio;
mod dynamics;
mod render_tiles;
mod session;
mod settings;
pub use settings::*;
mod spectrogram;
mod track;
mod tuple_hasher;
mod utils;

pub use analyzer::MultiTrackAnalyzer;
pub use audio::AudioFormatInfo;
pub use dynamics::{DeciBel, GuardClippingMode, GuardClippingStats, NormalizeTarget};
pub use render_tiles::{AudioRenderMetadata, RenderTileCache, encode_waveform_tile};
pub use session::MultiTrackSession;
pub use spectrogram::SpecSetting;
pub use track::{ReloadResult, TrackList};
pub use tuple_hasher::TupleIntMap;

pub type IdCh = (usize, usize);
pub type IdChVec = Vec<IdCh>;
pub type IdChArr = [IdCh];
pub type IdChMap<T> = TupleIntMap<IdCh, T>;
