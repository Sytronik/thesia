# Thesia: Multi-track Spectrogram / Waveform Viewer

This project is in a beta stage.

Since 2025, this project has incorporated AI-generated code, primarily for:
1. WebGL-related functionality using PixiJS
2. Audio playback using the `cpal` crate

The core algorithms for rendering spectrograms and waveforms are not AI-generated.

## Design Draft

![design_draft](https://github.com/Sytronik/thesia/assets/61383377/938e0425-999f-408c-ae16-82ddf207bc63)

## Develop the VS Code extension

Install Rust stable and Node.js 22.12 or later, then run:

```sh
npm ci
npm run dev
```

Press **F5** in VS Code to start the Extension Development Host. The launch
configuration runs the same build before launch. Select audio files in Explorer
and choose **Open in Thesia**. Rebuild and relaunch after changing the extension
or addon.

The extension host runs the Rust analysis and stores tracks for the lifetime of
the Thesia tab. Press **Space** to play or pause the selected track. In Remote
SSH, Explorer files are read on the SSH host and audio plays in the local Webview.
The local Webview displays the destination before uploading files dropped from
the OS. Use **Open in Thesia** when VS Code omits Explorer resource URIs from a
drop. The **Thesia** output channel reports first-render time, tile bytes,
request latency at the host, and extension host RSS.

To package the first release target, run `npm run package:vscode` on Linux x64
with a C build toolchain. CI builds on Ubuntu 22.04 and uploads
`dist/thesia-linux-x64.vsix`. The addon links OpenBLAS statically. Install the
VSIX in the SSH workspace from **Extensions: Install from VSIX…**.

## Develop the Tauri desktop app

Install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).
On Linux, also install ALSA and system OpenBLAS development packages
(`libasound2-dev` and `libopenblas-dev` on Debian or Ubuntu). On Windows,
install `openblas:x64-windows-static` and `openblas:x64-windows-static-md`
through vcpkg.

```sh
npm ci
npm run build:wasm
npm run dev:desktop
npm run build:desktop
```

Desktop bundles appear under `target/release/bundle`. The desktop app retains
its native playback, file associations, and platform BLAS configuration.
Build the Linux VSIX and the desktop app through their respective commands so
Cargo resolves each artifact's BLAS features separately.

## Repository layout

- `apps/vscode` contains the extension host and Webview entry point.
- `apps/desktop` contains the Tauri app and desktop UI.
- `packages/viewer` contains the shared Pixi viewport, time axis, host types, and tile decoders.
- `packages/vscode-protocol` defines extension host and Webview messages.
- `crates/core`, `crates/napi`, `crates/common`, and `crates/wasm` contain the shared analysis engine, Node bindings, shared Rust utilities, and axis WASM.

Run `cargo test --workspace`, `npm run lint`, and `npm exec tsc` before
requesting review. The TypeScript check needs the generated WASM package.

## Plan

- [ ] Releasing v1.0
- [ ] Selecting audio output device (and exclusive mode)
- [ ] Region selection and loop playback 
- [ ] STFT parameters preset
- [ ] pitch / formant tracker
- [ ] Adaptive STFT (sth like iZotope RX Editor)
- [ ] Showing the average FFT magnitude
- [ ] Save normalized audio
- [ ] Export as figures
