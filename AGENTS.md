# Repository Guidelines

## Project Structure & Module Organization
- `apps/desktop/src/` contains the desktop React UI and `src/*` imports resolve there. Tauri command wrappers and listeners live under its `api/`.
- `apps/desktop/src-tauri/` contains Tauri commands, native playback, menus, and packaging configuration.
- `apps/vscode/` contains the workspace extension host, Webview entry point, and extension manifest.
- `packages/viewer/` contains shared React/Pixi UI, host types, axis wrappers, and tile decoders. `packages/vscode-protocol/` contains Webview messages.
- `crates/core/` contains audio analysis and multi-track sessions. `crates/napi/` contains the extension's Node-API addon.
- `crates/common/` and `crates/wasm/` contain shared Rust utilities and the WASM axis calculations.
- `samples/` contains audio fixtures. `dist/`, `target/`, `crates/wasm/pkg/`, and `node_modules/` are generated.

## Build, Test, and Development Commands

- Install Node.js >= 22.12 and Rust stable, then run `npm ci`.
- `npm run dev:desktop` starts Tauri. `npm run dev:vscode` builds the extension host, Webview, and addon. Choose **Thesia Desktop** or **Thesia VS Code Extension** in VS Code before pressing F5.
- `npm run build:desktop` and `npm run build:vscode` build their respective local targets. `npm run build` builds both sequentially. Each target prepares WASM automatically.
- `npm run package:desktop` creates Tauri bundles. `npm run package:vscode` builds the Linux x64 VSIX on a Linux x64 host. Keep the Cargo builds separate to isolate BLAS features.
- `npm run check` builds the shared WASM package, lints, and checks types. Use `npm run build:wasm.debug` for an unoptimized WASM build.
- `npm run test:desktop` tests Tauri and the core with desktop BLAS. `npm run test:vscode` smoke-tests the previously built addon.
- `npm run clean` removes generated assets and dependencies. Use it only when intentionally resetting local build state.

## Coding Style & Naming Conventions
- TypeScript/React: 2-space indentation, strict typing, `PascalCase` components, `camelCase` functions, `useXxx` hooks.
- Run ESLint (`npm run lint`) and Prettier before opening PRs; use the repository's existing formatting conventions.
- Prefer the configured `src/*` alias for cross-directory frontend imports, and relative imports for colocated files such as SCSS modules.
- Rust: workspace uses edition 2024; keep `snake_case` for functions/modules and `CamelCase` for types; format with `cargo fmt`.
- Always write the decibel unit as `dB` in identifiers, even where `snake_case` applies (e.g., `gain_dB`). If a naming lint flags `dB`, disable that rule inline at the affected declaration.
- Keep SCSS modules colocated with components using `*.module.scss`.
- Do not use variables from `color-system.scss` directly in components or mixins. Define purpose-specific semantic color variables in `colors.scss`, then use those variables instead.
- When adding or renaming `#[tauri::command]` functions, update the matching TypeScript wrappers/types in `apps/desktop/src/api/`.
- For Pixi renderer changes, keep initialization, resize, render, and destroy paths explicit; avoid work in idle frames unless there is visible state to update.

## Testing Guidelines
- Rust tests are inline with `#[cfg(test)]` and `#[test]`; prefer deterministic fixtures from `samples/` when relevant.
- Frontend currently uses linting and TypeScript checks instead of a dedicated unit test framework.
- If changes touch `crates/wasm/`, rebuild `crates/wasm/pkg` with `npm run build:wasm` before frontend type/build checks.
- Baseline pre-PR check: `cargo test --workspace && npm run check && npm run build && npm run test:vscode`.

## Commit & Pull Request Guidelines
- Match current history style: short, imperative commit subjects (example: `fix panic when removing track quickly`).
- Keep commits focused on one logical change and explain non-obvious decisions in the body.
- PRs should include behavior summary, linked issue (if any), platform notes (macOS/Windows/Linux), and UI screenshots or recordings for visual changes.
- Ensure local checks pass before requesting review.
