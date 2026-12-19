# Thesia: Multi-track Spectrogram / Waveform Viewer

Thesia is available as a Tauri desktop app and a VS Code extension. Both are in beta.

Since 2025, this project has incorporated AI-generated code, primarily for:
1. WebGL-related functionality using PixiJS
2. Audio playback using the `cpal` crate

The core algorithms for rendering spectrograms and waveforms are not AI-generated.

## Design Draft

![design_draft](https://github.com/Sytronik/thesia/assets/61383377/938e0425-999f-408c-ae16-82ddf207bc63)

## Development

Install Rust stable and Node.js 22.12 or later, then run `npm ci` at the repository
root. Both apps build the shared WASM module automatically.

| Task | Desktop app | VS Code extension |
| --- | --- | --- |
| Develop | `npm run dev:desktop` | `npm run dev:vscode` |
| Build locally | `npm run build:desktop` | `npm run build:vscode` |
| Test | `npm run test:desktop` | `npm run test:vscode` after building |
| Package | `npm run package:desktop` | `npm run package:vscode` on Linux x64 |
| VS Code launch configuration | **Thesia Desktop** | **Thesia VS Code Extension** |

Select either configuration in **Run and Debug** and press **F5**. Each runs
the corresponding development command. Use `npm run build` to build both apps
locally. Desktop and extension builds run separately so Cargo can resolve each
app's BLAS features independently.

### Desktop app

Install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).
On Linux, also install ALSA and system OpenBLAS development packages
(`libasound2-dev` and `libopenblas-dev` on Debian or Ubuntu). On Windows,
install `openblas:x64-windows-static` and `openblas:x64-windows-static-md`
through vcpkg.

`dev:desktop` starts Vite and the native app. The desktop app supports native
playback and file associations for opening audio files from the file manager.
`build:desktop` produces the executable in `target/release`.
`package:desktop` creates installers under `target/release/bundle`.

### VS Code extension

`dev:vscode` builds the local extension host, Webview and native addon.
F5 runs this build before starting the Extension Development Host. Select audio
files in Explorer and choose **Open in Thesia**. Relaunch after changing the
extension or addon. See the [extension guide](apps/vscode/README.md) for controls
and Remote SSH support.

With Remote SSH, analysis runs on the SSH host and audio plays locally.
When you drop local files, VS Code shows the remote host and temporary directory
and asks for confirmation before uploading the files.
The **Thesia** output channel reports render time, tile bytes, host response
time and extension host memory usage.

`package:vscode` requires a Linux x64 host with a C build toolchain. It links
OpenBLAS statically and writes `dist/thesia-linux-x64.vsix`. Install the VSIX
in the SSH workspace using **Extensions: Install from VSIX…**.

### Checks and release artifacts

Run `npm run check` for WASM, lint and TypeScript checks, and
`cargo test --workspace` for the Rust tests. The extension smoke test uses
the locally built addon and audio fixtures in `samples`.

CI checks both apps on macOS, Windows and Linux. It uploads desktop installers
and a Linux x64 VSIX, which it tests in a container without system OpenBLAS.
The release workflow attaches both to a GitHub release draft.

### UI tests on Linux x64

The UI tests launch the built desktop app and install the packaged VSIX in a
fresh VS Code profile. Follow the [window test workflow](.github/workflows/windows-ui.yml)
for Node.js 24, Rust stable, the `wasm32-unknown-unknown` target, WebKitWebDriver,
`tauri-driver` and `dbus-run-session`. Each suite uses a separate D-Bus session
so opening test files leaves existing app windows alone.

After `npm ci`, install the test dependencies and build both targets separately
from the repository root.

```sh
npm ci --prefix tests/ui
npm run build:desktop
npm run package:vscode
```

Start Xvfb, a window manager and a PulseAudio null sink as shown in the workflow.
In that display session, run `npm run test:ui:desktop` or `npm run test:ui:vscode`
to test one app. Run `npm run test:ui:baseline` to test both apps three times
in succession. If a suite fails, investigate the screenshots and logs in
`dist/ui/` and restart the sequence.

Use the [regression checklist](docs/behavior-baseline.md) for manual checks,
including OS file associations, Remote SSH uploads and audible playback.

## Repository layout

- `apps/desktop` contains the Tauri app and desktop UI.
- `apps/vscode` contains the extension host and Webview entry point.
- `packages/viewer` contains the shared Pixi viewport, time axis, host types, and tile decoders.
- `packages/vscode-protocol` defines extension host and Webview messages.
- `crates/core`, `crates/napi`, `crates/common`, and `crates/wasm` contain the shared analysis engine, Node bindings, shared Rust utilities, and axis WASM.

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
