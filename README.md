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
| Package | `npm run package:desktop` | `npm run package:vscode` |
| VS Code launch configuration | **Thesia Desktop** | **Thesia VS Code Extension** |

Select either configuration in **Run and Debug** and press **F5**. Each runs
the corresponding development command. Use `npm run build` to build both apps
locally. Desktop and extension builds run separately so Cargo can resolve each
app's BLAS features independently. Both apps use Accelerate on macOS and
OpenBLAS on Windows and Linux for Mel spectrogram matrix multiplication.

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

Local builds and VSIX packages use the same native addon. On Windows x64,
install `openblas:x64-windows-static-md` through vcpkg. On Linux x64, install
a C build toolchain to compile OpenBLAS. Both targets link OpenBLAS statically,
so extension users do not need to install it. macOS provides Accelerate.

`dev:vscode` builds the local extension host, Webview and native addon.
F5 runs this build and starts Vite on `127.0.0.1:5174` before launching the
Extension Development Host. Select audio files in Explorer and choose **Open in
Thesia...**. Save React components or styles to update the open Webview. Relaunch
after changing the extension host, native addon or WASM. The **Serve Thesia
Webview** task stays running between debug sessions. Stop it with **Tasks:
Terminate Task** when finished. See the [extension guide](apps/vscode/README.md) for controls
and Remote SSH support.

With Remote SSH, analysis runs on the SSH host and audio plays locally.
When you drop local files, VS Code shows the remote host and temporary directory
and asks for confirmation before uploading the files.
The **Thesia** output channel reports render time, tile bytes, host response
time and extension host memory usage.

`npm run package:vscode` builds a VSIX for the host OS and CPU. It writes
`dist/thesia-<target>.vsix`. Choose the package that matches the machine running
the extension host. For Remote SSH, install that package in the SSH workspace
using **Extensions: Install from VSIX…**.

### Checks and release artifacts

Run `npm run check` for WASM, lint and TypeScript checks, `npm run test:unit`
for the viewer and host tests, and `cargo test --workspace` for the Rust tests.
The extension smoke test uses the locally built addon and fixtures in `samples`.

[CI](.github/workflows/test.yml) builds native packages, checks the packaged
addon, then runs [UI tests](.github/workflows/windows-ui.yml) on separate runners
using the downloaded installers and VSIX files.

| Platform | VSIX target | Desktop installation and UI driver |
| --- | --- | --- |
| Linux x64 | `linux-x64` | Install the DEB and run WebKitWebDriver under Xvfb |
| Windows x64 | `win32-x64` | Install the MSI silently and run Edge WebDriver against WebView2 |
| macOS Apple silicon | `darwin-arm64` | Mount the DMG, copy the app and launch it with XCUITest |
| macOS Intel | `darwin-x64` | Mount the DMG, copy the app and launch it with XCUITest |

Each push to `main` or pull request update tests each app once per platform.
Each UI job starts as soon as its package is ready, independently of the other
app. A newer run cancels older checks for the same PR or `main`.
Manual CI runs and [release builds](.github/workflows/publish.yml) require three
consecutive passes per app on every platform. The release draft reuses the
packages from these jobs. Linux ARM64 remains a separate desktop-only release build.
The Linux x64 VSIX also runs in a container without system OpenBLAS.

### UI tests

Use Node.js 24 and install the UI dependencies separately. From the repo root run

```sh
npm ci --prefix tests/ui
npm run package:desktop
npm run package:vscode
```

Set `THESIA_DESKTOP` to the installed executable on Windows or Linux, or the
copied `.app` on macOS. Local runs default to the release executable or bundle
under `target/release`. Close any running Thesia instance before testing.

- Linux needs WebKitWebDriver, `tauri-driver`, D-Bus, a display and an audio sink.
  The workflow sets up Xvfb, Openbox and a PulseAudio null sink. The desktop
  test uses Ctrl+Right for zoom because WebKitGTK drops wheel modifiers.
- Windows needs `tauri-driver` and an Edge driver matching WebView2. Run
  locally in a non-elevated shell. EdgeDriver manages the WebView2 profile.
  The two launches in each round share a temporary Thesia settings directory.
  On elevated GitHub-hosted runners the test sets a WebView2 debugging port
  for `thesia.exe` only and removes the policy value afterward.
  If the runner has no audio endpoint, the desktop test checks seeking while
  paused and reports that playback could not be tested.
- macOS needs Xcode 16 or later and the Ruby `xcodeproj` gem. The test launches
  the installed app, opens mono and stereo files, exercises playback and
  seeking, switches tracks and removes one. Local runs and the macOS 15 arm64
  CI job also check the spectrogram in the actual window. Hosted Intel and
  macOS 26 interaction jobs omit this screenshot assertion because Intel
  cannot create shaders and macOS 26 captures omit the WebGL layers.

On macOS 26 arm64 CI, a separate WKWebView test checks WebGL 2 pixels before
presentation. It renders waveform and spectrogram tiles from `samples/sample_48k.wav`
using the shared viewer modules. To run it locally on a Mac with Xcode and
the project dependencies, run `npm run build:wasm`, `npm run build:addon`, then
`node tests/ui/webgl/run.mjs`. The native addon supplies audio tiles only.
The installed app uses the same DMG for both arm64 window tests.

Run `npm run test:ui:desktop` or `npm run test:ui:vscode` to test one app.
ExTester installs the VSIX in a fresh profile for each run. On GitHub-hosted
Linux and macOS runners the VS Code tests use SwiftShader for WebGL.
They cover Explorer imports, rendering, navigation, settings, playback, reordering,
reload recovery and tab restoration. Run `npm run test:ui:baseline` for three
pairs. Screenshots and logs go to `dist/ui/<timestamp>/<round>/<app>`.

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
