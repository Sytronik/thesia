use std::cell::RefCell;
use std::mem::{align_of, size_of};
use std::sync::LazyLock;

use fast_image_resize::images::{TypedImage, TypedImageRef};
use fast_image_resize::{FilterType, ResizeAlg, ResizeOptions, Resizer, pixels};
use ndarray::ArrayView2;

use super::SPECTROGRAM_TILE_SIZE;

const SPECTROGRAM_TILE_GUTTER: usize = 4;

pub(super) fn encode_spectrogram_tile(
    spectrogram: ArrayView2<'_, u16>,
    colormap_rgba: &[u8],
    revision: u64,
    level_x: u32,
    level_y: u32,
    tile_x: u32,
    tile_y: u32,
) -> Vec<u8> {
    let scale_x = 1usize.checked_shl(level_x).unwrap_or(usize::MAX);
    let scale_y = 1usize.checked_shl(level_y).unwrap_or(usize::MAX);
    let lod_width = spectrogram.shape()[1].div_ceil(scale_x);
    let lod_height = spectrogram.shape()[0].div_ceil(scale_y);
    let start_x = (tile_x as usize).saturating_mul(SPECTROGRAM_TILE_SIZE);
    let start_y = (tile_y as usize).saturating_mul(SPECTROGRAM_TILE_SIZE);
    let core_width = lod_width.saturating_sub(start_x).min(SPECTROGRAM_TILE_SIZE);
    let core_height = lod_height
        .saturating_sub(start_y)
        .min(SPECTROGRAM_TILE_SIZE);
    let origin_x = start_x.saturating_sub(SPECTROGRAM_TILE_GUTTER);
    let origin_y = start_y.saturating_sub(SPECTROGRAM_TILE_GUTTER);
    let (width, height) = if core_width == 0 || core_height == 0 {
        (0, 0)
    } else {
        (
            lod_width
                .min(start_x + core_width + SPECTROGRAM_TILE_GUTTER)
                .saturating_sub(origin_x),
            lod_height
                .min(start_y + core_height + SPECTROGRAM_TILE_GUTTER)
                .saturating_sub(origin_y),
        )
    };

    let mut bytes = Vec::with_capacity(40 + width * height * 4);
    bytes.extend_from_slice(&revision.to_le_bytes());
    bytes.extend_from_slice(&(width as u32).to_le_bytes());
    bytes.extend_from_slice(&(height as u32).to_le_bytes());
    bytes.extend_from_slice(&level_x.to_le_bytes());
    bytes.extend_from_slice(&level_y.to_le_bytes());
    bytes.extend_from_slice(&tile_x.to_le_bytes());
    bytes.extend_from_slice(&tile_y.to_le_bytes());
    bytes.extend_from_slice(&(origin_x as u32).to_le_bytes());
    bytes.extend_from_slice(&(origin_y as u32).to_le_bytes());

    if width == 0 || height == 0 {
        return bytes;
    }

    let lod_pixels = resize_spectrogram_tile(
        spectrogram,
        lod_width,
        lod_height,
        origin_x,
        origin_y,
        width,
        height,
    );
    let color_count = colormap_rgba.len() / 4;
    for row in lod_pixels.chunks_exact(width).rev() {
        for value in row {
            let color_index = if color_count <= 1 {
                0
            } else {
                (value.0 as usize * (color_count - 1) + u16::MAX as usize / 2) / u16::MAX as usize
            };
            let offset = color_index * 4;
            bytes.extend_from_slice(&colormap_rgba[offset..offset + 4]);
        }
    }
    bytes
}

fn resize_spectrogram_tile(
    spectrogram: ArrayView2<'_, u16>,
    lod_width: usize,
    lod_height: usize,
    start_x: usize,
    start_y: usize,
    width: usize,
    height: usize,
) -> Vec<pixels::U16> {
    static RESIZE_OPTIONS: LazyLock<ResizeOptions> = LazyLock::new(|| {
        ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3))
    });
    thread_local! {
        static RESIZER: RefCell<Resizer> = RefCell::new(Resizer::new());
    }

    let src_width = spectrogram.shape()[1];
    let src_height = spectrogram.shape()[0];
    let src_pixels = as_u16_pixels(
        spectrogram
            .as_slice()
            .expect("spectrogram must be contiguous"),
    );
    let src_image = TypedImageRef::new(src_width as u32, src_height as u32, src_pixels).unwrap();
    let mut dst_pixels = vec![pixels::U16::new(0); width * height];
    let mut dst_image =
        TypedImage::<pixels::U16>::from_pixels_slice(width as u32, height as u32, &mut dst_pixels)
            .unwrap();
    let left = start_x as f64 * src_width as f64 / lod_width as f64;
    let top = start_y as f64 * src_height as f64 / lod_height as f64;
    let right = (start_x + width) as f64 * src_width as f64 / lod_width as f64;
    let bottom = (start_y + height) as f64 * src_height as f64 / lod_height as f64;
    let options = RESIZE_OPTIONS.crop(left, top, right - left, bottom - top);
    RESIZER.with_borrow_mut(|resizer| {
        resizer
            .resize_typed(&src_image, &mut dst_image, &options)
            .unwrap();
    });
    dst_pixels
}

fn as_u16_pixels(values: &[u16]) -> &[pixels::U16] {
    // fast_image_resize::pixels::U16 is a repr(C) single-u16 pixel wrapper.
    debug_assert_eq!(size_of::<u16>(), size_of::<pixels::U16>());
    debug_assert_eq!(align_of::<u16>(), align_of::<pixels::U16>());
    unsafe { std::slice::from_raw_parts(values.as_ptr().cast(), values.len()) }
}
