use std::sync::Arc;

use audioadapter_buffers::direct::SequentialSliceOfVecs;
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{Sample, SampleFormat, SizedSample, Stream};
use rubato::{
    Async, FixedAsync, Resampler, SincInterpolationParameters, SincInterpolationType,
    WindowFunction,
};

use super::device::{DeviceIdentity, choose_stream_config, default_output_device, device_identity};
use super::state::{PlaybackData, SharedPlayback, set_error};

const RUBATO_CHUNK_SIZE: usize = 1024;
const RUBATO_SINC_LEN: usize = 256;
const RUBATO_OVERSAMPLING: usize = 128;
const RUBATO_MAX_GENERATE_ATTEMPTS: usize = 16;
const RUBATO_QUEUE_COMPACT_THRESHOLD: usize = 8192;
const RUBATO_WINDOW: WindowFunction = WindowFunction::BlackmanHarris2;

pub(super) struct OutputStreamState {
    _stream: Stream,
    pub(super) device: DeviceIdentity,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct RubatoConfigKey {
    input_sample_rate: u32,
    output_sample_rate: u32,
    n_output_channels: usize,
}

struct RubatoStreamResampler {
    key: RubatoConfigKey,
    resampler: Async<f32>,
    input_buffer: Vec<Vec<f32>>,
    output_buffer: Vec<Vec<f32>>,
    queued_interleaved: Vec<f32>,
    i_queued_sample: usize,
    n_delay_frames_to_drop: usize,
    i_input_frame: usize,
    n_drain_chunks_left: usize,
}

impl RubatoStreamResampler {
    fn new(
        input_sample_rate: u32,
        output_sample_rate: u32,
        n_output_channels: usize,
    ) -> Result<Self, String> {
        if input_sample_rate == 0 || output_sample_rate == 0 {
            return Err("Invalid sample rate for resampler".to_string());
        }
        if n_output_channels == 0 {
            return Err("Invalid output channel count for resampler".to_string());
        }

        let ratio = output_sample_rate as f64 / input_sample_rate as f64;
        let params = SincInterpolationParameters {
            sinc_len: RUBATO_SINC_LEN,
            f_cutoff: None,
            oversampling_factor: RUBATO_OVERSAMPLING,
            interpolation: SincInterpolationType::Cubic,
            window: RUBATO_WINDOW,
        };
        let resampler = Async::<f32>::new_sinc(
            ratio,
            1.0,
            &params,
            RUBATO_CHUNK_SIZE,
            n_output_channels,
            FixedAsync::Output,
        )
        .map_err(|e| format!("Failed to build rubato resampler: {}", e))?;
        let n_delay_frames_to_drop = resampler.output_delay();
        let input_buffer = vec![vec![0.; resampler.input_frames_max()]; n_output_channels];
        let output_buffer = vec![vec![0.; resampler.output_frames_max()]; n_output_channels];

        Ok(Self {
            key: RubatoConfigKey {
                input_sample_rate,
                output_sample_rate,
                n_output_channels,
            },
            resampler,
            input_buffer,
            output_buffer,
            queued_interleaved: Vec::with_capacity(n_output_channels * RUBATO_CHUNK_SIZE * 4),
            i_queued_sample: 0,
            n_delay_frames_to_drop,
            i_input_frame: 0,
            n_drain_chunks_left: 0,
        })
    }

    fn matches(
        &self,
        input_sample_rate: u32,
        output_sample_rate: u32,
        n_output_channels: usize,
    ) -> bool {
        self.key
            == RubatoConfigKey {
                input_sample_rate,
                output_sample_rate,
                n_output_channels,
            }
    }

    fn reset_for_cursor(&mut self, position_frame: f64) {
        self.resampler.reset();
        self.n_delay_frames_to_drop = self.resampler.output_delay();
        self.i_input_frame = position_frame.max(0.).floor() as usize;
        self.n_drain_chunks_left = 0;
        self.queued_interleaved.clear();
        self.i_queued_sample = 0;
    }

    fn n_available_output_frames(&self) -> usize {
        let n_available_samples = self
            .queued_interleaved
            .len()
            .saturating_sub(self.i_queued_sample);
        n_available_samples / self.key.n_output_channels
    }

    fn read_frame(&mut self, dst: &mut [f32]) -> bool {
        if dst.len() < self.key.n_output_channels || self.n_available_output_frames() == 0 {
            return false;
        }
        let i_start_sample = self.i_queued_sample;
        let i_end_sample = i_start_sample + self.key.n_output_channels;
        dst[..self.key.n_output_channels]
            .copy_from_slice(&self.queued_interleaved[i_start_sample..i_end_sample]);
        self.i_queued_sample = i_end_sample;

        if self.i_queued_sample == self.queued_interleaved.len() {
            self.queued_interleaved.clear();
            self.i_queued_sample = 0;
        } else if self.i_queued_sample >= RUBATO_QUEUE_COMPACT_THRESHOLD
            && self.i_queued_sample * 2 >= self.queued_interleaved.len()
        {
            self.queued_interleaved.drain(..self.i_queued_sample);
            self.i_queued_sample = 0;
        }
        true
    }

    fn append_output(&mut self, n_output_frames: usize) {
        if n_output_frames == 0 {
            return;
        }

        let n_dropped_frames = self.n_delay_frames_to_drop.min(n_output_frames);
        self.n_delay_frames_to_drop -= n_dropped_frames;
        let n_kept_frames = n_output_frames - n_dropped_frames;
        if n_kept_frames == 0 {
            return;
        }

        self.queued_interleaved
            .reserve(n_kept_frames * self.key.n_output_channels);
        for i_frame in n_dropped_frames..n_output_frames {
            for i_ch in 0..self.key.n_output_channels {
                self.queued_interleaved
                    .push(self.output_buffer[i_ch][i_frame]);
            }
        }
    }

    fn process_chunk(
        &mut self,
        playback: &PlaybackData,
        n_total_frames: usize,
    ) -> Result<bool, String> {
        if self.i_input_frame >= n_total_frames && self.n_drain_chunks_left == 0 {
            return Ok(false);
        }
        let n_out_channels = self.key.n_output_channels;
        let n_needed_input_frames = self.resampler.input_frames_next();

        for input_channel in self.input_buffer.iter_mut().take(n_out_channels) {
            if input_channel.len() < n_needed_input_frames {
                input_channel.resize(n_needed_input_frames, 0.);
            }
            input_channel[..n_needed_input_frames].fill(0.);
        }

        let n_available_input_frames = n_total_frames.saturating_sub(self.i_input_frame);
        let n_copied_input_frames = n_available_input_frames.min(n_needed_input_frames);
        for i_frame in 0..n_copied_input_frames {
            let i_source_frame = self.i_input_frame + i_frame;
            for (i_out_ch, input_channel) in self
                .input_buffer
                .iter_mut()
                .enumerate()
                .take(n_out_channels)
            {
                input_channel[i_frame] =
                    source_sample_for_output(playback, i_source_frame, i_out_ch, n_out_channels);
            }
        }
        self.i_input_frame += n_copied_input_frames;
        if self.i_input_frame >= n_total_frames && self.n_drain_chunks_left == 0 {
            self.n_drain_chunks_left = 1;
        }
        if n_copied_input_frames == 0 && self.n_drain_chunks_left > 0 {
            self.n_drain_chunks_left -= 1;
        }

        let output_frames_capacity = self.output_buffer.first().map_or(0, Vec::len);
        let input_adapter = SequentialSliceOfVecs::new(
            self.input_buffer.as_slice(),
            n_out_channels,
            n_needed_input_frames,
        )
        .map_err(|e| format!("rubato input adapter error: {}", e))?;
        let mut output_adapter = SequentialSliceOfVecs::new_mut(
            self.output_buffer.as_mut_slice(),
            n_out_channels,
            output_frames_capacity,
        )
        .map_err(|e| format!("rubato output adapter error: {}", e))?;
        let (_, n_output_frames) = self
            .resampler
            .process_into_buffer(&input_adapter, &mut output_adapter, None)
            .map_err(|e| format!("rubato process error: {}", e))?;
        self.append_output(n_output_frames);

        Ok(self.n_available_output_frames() > 0
            || self.i_input_frame < n_total_frames
            || self.n_drain_chunks_left > 0)
    }
}

#[derive(Default)]
struct RenderState {
    rubato_resampler: Option<RubatoStreamResampler>,
    observed_cursor_version: Option<u64>,
    frame_buffer: Vec<f32>,
}

fn source_sample_for_output(
    playback: &PlaybackData,
    i_source_frame: usize,
    i_output_channel: usize,
    n_output_channels: usize,
) -> f32 {
    if playback.n_input_channels == 0 {
        return 0.;
    }
    let i_source_sample = i_source_frame * playback.n_input_channels;
    if i_source_sample >= playback.samples.len() {
        return 0.;
    }

    if playback.n_input_channels == 1 {
        return playback.samples[i_source_sample];
    }

    if n_output_channels == 1 {
        let left = playback.samples[i_source_sample];
        let right = playback.samples[i_source_sample + 1.min(playback.n_input_channels - 1)];
        return (left + right) * 0.5;
    }

    let i_source_channel = if playback.n_input_channels == 2 {
        i_output_channel % 2
    } else {
        i_output_channel.min(playback.n_input_channels - 1)
    };
    playback.samples[i_source_sample + i_source_channel]
}

fn fill_silence<T, F>(data: &mut [T], convert: &F)
where
    T: Copy,
    F: Fn(f32) -> T,
{
    for sample in data {
        *sample = convert(0.);
    }
}

fn n_playback_frames(playback: &PlaybackData) -> usize {
    playback
        .samples
        .len()
        .checked_div(playback.n_input_channels)
        .unwrap_or(0)
}

fn clamp_output<T: SizedSample>(value: f32) -> f32 {
    // dasp_sample expects integer conversions in [-1, 1). At +1, I24 and U24 exceed their maxima.
    let max = if T::FORMAT.is_float() {
        1.0
    } else {
        1.0_f32.next_down()
    };
    value.clamp(-1.0, max)
}

fn fill_output_without_resampler<T, F>(
    data: &mut [T],
    n_output_channels: usize,
    playback: &mut PlaybackData,
    n_total_frames: usize,
    shared: &SharedPlayback,
    convert: &F,
) where
    T: SizedSample,
    F: Fn(f32) -> T,
{
    let mut reached_end = false;
    for frame in data.chunks_mut(n_output_channels) {
        let i_source_frame = playback.position_frame.max(0.).floor() as usize;
        if i_source_frame >= n_total_frames {
            reached_end = true;
            for sample in frame {
                *sample = convert(0.);
            }
            continue;
        }

        for (i_out_ch, sample) in frame.iter_mut().enumerate() {
            let value =
                source_sample_for_output(playback, i_source_frame, i_out_ch, n_output_channels);
            *sample = convert(clamp_output::<T>(value * playback.volume));
        }
        playback.position_frame = (playback.position_frame + 1.).min(n_total_frames as f64);
    }

    if reached_end {
        playback.position_frame = n_total_frames as f64;
        if playback.is_playing {
            playback.is_playing = false;
            shared.mark_track_end();
        }
    }
}

fn fill_output_with_rubato<T, F>(
    data: &mut [T],
    n_output_channels: usize,
    output_sample_rate: u32,
    playback: &mut PlaybackData,
    render_state: &mut RenderState,
    shared: &SharedPlayback,
    convert: &F,
) where
    T: SizedSample,
    F: Fn(f32) -> T,
{
    let mut cursor_changed = render_state.observed_cursor_version != Some(playback.cursor_version);
    render_state.observed_cursor_version = Some(playback.cursor_version);

    let needs_new_resampler = match render_state.rubato_resampler.as_ref() {
        Some(resampler) => {
            !resampler.matches(playback.sample_rate, output_sample_rate, n_output_channels)
        }
        None => true,
    };
    if needs_new_resampler {
        match RubatoStreamResampler::new(
            playback.sample_rate,
            output_sample_rate,
            n_output_channels,
        ) {
            Ok(resampler) => {
                render_state.rubato_resampler = Some(resampler);
                cursor_changed = true;
            }
            Err(err) => {
                log::error!("{}", err);
                playback.is_playing = false;
                shared.mark_stream_error(err);
                fill_silence(data, convert);
                return;
            }
        }
    }

    let resampler = render_state.rubato_resampler.as_mut().unwrap();
    if cursor_changed {
        resampler.reset_for_cursor(playback.position_frame);
    }
    if render_state.frame_buffer.len() < n_output_channels {
        render_state.frame_buffer.resize(n_output_channels, 0.);
    }

    let n_total_frames = n_playback_frames(playback);
    let step = playback.sample_rate as f64 / output_sample_rate as f64;
    let mut reached_end = false;
    let mut process_error: Option<(usize, String)> = None;

    for (i_frame, frame) in data.chunks_mut(n_output_channels).enumerate() {
        let mut has_frame =
            resampler.read_frame(&mut render_state.frame_buffer[..n_output_channels]);
        let mut can_generate = true;
        let mut n_attempts = 0;
        while !has_frame && can_generate && n_attempts < RUBATO_MAX_GENERATE_ATTEMPTS {
            n_attempts += 1;
            match resampler.process_chunk(playback, n_total_frames) {
                Ok(has_more) => {
                    can_generate = has_more;
                }
                Err(err) => {
                    process_error = Some((i_frame, err));
                    break;
                }
            }
            has_frame = resampler.read_frame(&mut render_state.frame_buffer[..n_output_channels]);
        }

        if process_error.is_some() {
            break;
        }

        if !has_frame {
            reached_end = true;
            for sample in frame {
                *sample = convert(0.);
            }
            continue;
        }

        for (i_out_ch, sample) in frame.iter_mut().enumerate() {
            let value = render_state.frame_buffer[i_out_ch] * playback.volume;
            *sample = convert(clamp_output::<T>(value));
        }
        playback.position_frame = (playback.position_frame + step).min(n_total_frames as f64);
    }

    if let Some((i_failed_frame, err)) = process_error {
        log::error!("{}", err);
        playback.is_playing = false;
        shared.mark_stream_error(err);
        let i_start_sample = i_failed_frame * n_output_channels;
        fill_silence(&mut data[i_start_sample..], convert);
        return;
    }

    if reached_end {
        playback.position_frame = n_total_frames as f64;
        if playback.is_playing {
            playback.is_playing = false;
            shared.mark_track_end();
        }
    }
}

fn fill_output<T, F>(
    data: &mut [T],
    n_output_channels: usize,
    output_sample_rate: u32,
    shared: &SharedPlayback,
    render_state: &mut RenderState,
    convert: F,
) where
    T: SizedSample,
    F: Fn(f32) -> T,
{
    let mut playback = shared.data.lock();

    if n_output_channels == 0 || output_sample_rate == 0 {
        return;
    }

    if !playback.is_playing
        || playback.samples.is_empty()
        || playback.n_input_channels == 0
        || playback.sample_rate == 0
    {
        fill_silence(data, &convert);
        return;
    }

    let n_total_frames = n_playback_frames(&playback);
    if n_total_frames == 0 {
        playback.is_playing = false;
        playback.position_frame = 0.;
        shared.mark_track_end();
        fill_silence(data, &convert);
        return;
    }

    if playback.sample_rate == output_sample_rate {
        render_state.rubato_resampler = None;
        fill_output_without_resampler(
            data,
            n_output_channels,
            &mut playback,
            n_total_frames,
            shared,
            &convert,
        );
        return;
    }

    fill_output_with_rubato(
        data,
        n_output_channels,
        output_sample_rate,
        &mut playback,
        render_state,
        shared,
        &convert,
    );
}

fn build_sample_stream<T: SizedSample>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    shared: &Arc<SharedPlayback>,
    convert: impl Fn(f32) -> T + Send + 'static,
) -> Result<Stream, cpal::Error> {
    let n_out_channels = config.channels as usize;
    let sr = config.sample_rate;
    let shared_for_error = Arc::clone(shared);
    let err_fn = move |err: cpal::Error| {
        log::error!("audio stream error: {}", err);
        shared_for_error.mark_stream_error(err.to_string());
    };

    let shared = Arc::clone(shared);
    let mut render_state = RenderState::default();
    device.build_output_stream(
        config,
        move |data: &mut [T], _| {
            fill_output(
                data,
                n_out_channels,
                sr,
                &shared,
                &mut render_state,
                &convert,
            );
        },
        err_fn,
        None,
    )
}

fn build_output_stream(
    shared: &Arc<SharedPlayback>,
    requested_sample_rate: Option<u32>,
) -> Result<OutputStreamState, String> {
    let device = default_output_device()?;
    let device_identity = device_identity(&device)?;

    let (config, sample_format, selected_sr) =
        choose_stream_config(&device, requested_sample_rate)?;
    let n_out_channels = config.channels as usize;

    let stream = match sample_format {
        SampleFormat::F32 => {
            build_sample_stream(&device, config, shared, std::convert::identity::<f32>)
        }
        SampleFormat::I16 => {
            build_sample_stream(&device, config, shared, <i16 as Sample>::from_sample)
        }
        SampleFormat::U16 => {
            build_sample_stream(&device, config, shared, <u16 as Sample>::from_sample)
        }
        SampleFormat::I24 => {
            build_sample_stream(&device, config, shared, <cpal::I24 as Sample>::from_sample)
        }
        SampleFormat::U24 => {
            build_sample_stream(&device, config, shared, <cpal::U24 as Sample>::from_sample)
        }
        _ => {
            return Err(format!(
                "Unsupported output sample format from device: {:?}",
                sample_format
            ));
        }
    }
    .map_err(|e| format!("Failed to build output stream: {}", e))?;

    stream
        .play()
        .map_err(|e| format!("Failed to start output stream: {}", e))?;

    log::info!(
        "device: {} ({}), sr: {}, channels: {}, format: {:?}",
        device_identity.name,
        device_identity.id,
        selected_sr,
        n_out_channels,
        sample_format
    );

    Ok(OutputStreamState {
        _stream: stream,
        device: device_identity,
    })
}

pub(super) fn rebuild_stream(
    shared: &Arc<SharedPlayback>,
    requested_sample_rate: Option<u32>,
    stream_state: &mut Option<OutputStreamState>,
    current_error: &mut String,
) -> bool {
    match build_output_stream(shared, requested_sample_rate) {
        Ok(new_stream_state) => {
            *stream_state = Some(new_stream_state);
            set_error(current_error, None)
        }
        Err(err_str) => {
            log::error!("{}", err_str);
            *stream_state = None;
            let mut playback = shared.data.lock();
            playback.is_playing = false;
            set_error(current_error, Some(err_str))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playback(samples: Vec<f32>, n_input_channels: usize) -> PlaybackData {
        PlaybackData {
            samples,
            n_input_channels,
            sample_rate: 48_000,
            volume: 1.0,
            ..Default::default()
        }
    }

    #[test]
    fn output_formats_preserve_clipping_and_trailing_silence() {
        fn render<T: SizedSample>(convert: fn(f32) -> T) -> [T; 6] {
            let shared = SharedPlayback::default();
            let mut track = playback(vec![-1.5, 0.0, 0.5, 1.0, 1.5], 1);
            track.is_playing = true;
            *shared.data.lock() = track;
            let mut data = [convert(0.25); 6];
            fill_output(
                &mut data,
                1,
                48_000,
                &shared,
                &mut RenderState::default(),
                convert,
            );
            assert!(shared.take_track_end());
            assert!(!shared.take_track_end());
            data
        }

        assert_eq!(render(std::convert::identity), [-1., 0., 0.5, 1., 1., 0.]);
        assert_eq!(
            render(i16::from_sample),
            [i16::MIN, 0, 16384, i16::MAX, i16::MAX, 0]
        );
        assert_eq!(
            render(u16::from_sample),
            [0, 32768, 49152, u16::MAX, u16::MAX, 32768]
        );
        assert_eq!(
            render(cpal::I24::from_sample).map(|x| x.inner()),
            [-8388608, 0, 4194304, 8388607, 8388607, 0]
        );
        assert_eq!(
            render(cpal::U24::from_sample).map(|x| x.inner()),
            [0, 8388608, 12582912, 16777215, 16777215, 8388608]
        );
    }

    #[test]
    fn resampling_advances_in_source_frames_and_discards_buffered_audio_on_seek() {
        let shared = SharedPlayback::default();
        let mut track = playback(vec![0.5; 8192], 1);
        track.samples[4096..].fill(-0.5);
        track.is_playing = true;
        *shared.data.lock() = track;
        let mut state = RenderState::default();
        let mut data = [0.; 256];
        fill_output(
            &mut data,
            1,
            24_000,
            &shared,
            &mut state,
            std::convert::identity,
        );
        assert!(data[255] > 0.4);
        {
            let mut track = shared.data.lock();
            assert_eq!(track.position_frame, 512.);
            track.position_frame = 4096.;
            track.cursor_version += 1;
        }
        fill_output(
            &mut data,
            1,
            24_000,
            &shared,
            &mut state,
            std::convert::identity,
        );
        assert!(data[255] < -0.4);
        assert_eq!(shared.data.lock().position_frame, 4608.);
        assert!(!shared.take_track_end());
    }

    #[test]
    fn source_sample_for_output_maps_channel_layouts() {
        let mono = playback(vec![0.25], 1);
        assert_eq!(source_sample_for_output(&mono, 0, 0, 2), 0.25);
        assert_eq!(source_sample_for_output(&mono, 0, 1, 2), 0.25);

        let stereo = playback(vec![0.2, 0.8], 2);
        assert_eq!(source_sample_for_output(&stereo, 0, 0, 1), 0.5);
        assert_eq!(source_sample_for_output(&stereo, 0, 0, 4), 0.2);
        assert_eq!(source_sample_for_output(&stereo, 0, 1, 4), 0.8);
        assert_eq!(source_sample_for_output(&stereo, 0, 2, 4), 0.2);
        assert_eq!(source_sample_for_output(&stereo, 0, 3, 4), 0.8);

        let surround = playback(vec![0.1, 0.2, 0.3], 3);
        assert_eq!(source_sample_for_output(&surround, 0, 0, 4), 0.1);
        assert_eq!(source_sample_for_output(&surround, 0, 1, 4), 0.2);
        assert_eq!(source_sample_for_output(&surround, 0, 2, 4), 0.3);
        assert_eq!(source_sample_for_output(&surround, 0, 3, 4), 0.3);
        assert_eq!(source_sample_for_output(&surround, 1, 0, 4), 0.0);
    }

    #[test]
    fn fill_output_without_resampler_clamps_and_stops_at_end() {
        let shared = SharedPlayback::default();
        let mut playback = playback(vec![0.6, -0.75], 1);
        playback.track_id = Some(7);
        playback.volume = 2.0;
        playback.is_playing = true;
        let mut data = [9.0f32; 4];

        fill_output_without_resampler(
            &mut data,
            1,
            &mut playback,
            2,
            &shared,
            &std::convert::identity,
        );

        assert_eq!(data, [1.0, -1.0, 0.0, 0.0]);
        assert_eq!(playback.position_frame, 2.0);
        assert!(!playback.is_playing);
        assert!(shared.take_track_end());
    }

    #[test]
    fn fill_output_writes_silence_when_playback_is_not_ready() {
        let shared = SharedPlayback::default();
        {
            let mut playback = shared.data.lock();
            playback.samples = vec![0.5, -0.5];
            playback.n_input_channels = 1;
            playback.sample_rate = 48_000;
            playback.is_playing = false;
        }
        let mut render_state = RenderState::default();
        let mut data = [7.0f32; 4];

        fill_output(
            &mut data,
            2,
            48_000,
            &shared,
            &mut render_state,
            std::convert::identity,
        );

        assert_eq!(data, [0.0; 4]);
        assert!(!shared.take_track_end());
    }
}
