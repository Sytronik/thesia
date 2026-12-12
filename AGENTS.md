# Repository Guidelines

## Project Structure & Module Organization
- `apps/vscode/` contains the workspace extension host, Webview entry point, and extension manifest.
- `apps/desktop/src/` contains the desktop React UI and `src/*` imports resolve there. Tauri command wrappers and listeners live under its `api/`.
- `apps/desktop/src-tauri/` contains Tauri commands, native playback, menus, and packaging configuration.
- `packages/viewer/` contains shared React/Pixi UI, host types, axis wrappers, and tile decoders. `packages/vscode-protocol/` contains Webview messages.
- `crates/core/` contains audio analysis and multi-track sessions. `crates/napi/` contains the extension's Node-API addon.
- `crates/common/` and `crates/wasm/` contain shared Rust utilities and the WASM axis calculations.
- `samples/` contains audio fixtures. `dist/`, `target/`, `crates/wasm/pkg/`, and `node_modules/` are generated.

## Build, Test, and Development Commands

- Install Node.js >= 22.12 and Rust stable, then run `npm ci`.
- `npm run dev` builds the local VS Code extension, Webview, and addon. Use F5 to launch the Extension Development Host.
- `npm run dev:desktop` and `npm run build:desktop` develop and package the desktop application. Build the WASM package before running the desktop dev server.
- `npm run build:wasm` builds the shared WASM package. Use `npm run build:wasm.debug` for an unoptimized build.
- `npm run package:vscode` builds the Linux x64 VSIX on a Linux x64 host. Build this separately from Tauri to keep the Cargo BLAS features independent.
- `cargo test --workspace`, `npm run lint`, and `npm exec tsc` run tests and checks. Generate the WASM package before TypeScript checks.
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
- Baseline pre-PR check: `cargo test --workspace && npm run build:wasm && npm run lint && npm exec tsc && npm run build:desktop`.

## Commit & Pull Request Guidelines
- Match current history style: short, imperative commit subjects (example: `fix panic when removing track quickly`).
- Keep commits focused on one logical change and explain non-obvious decisions in the body.
- PRs should include behavior summary, linked issue (if any), platform notes (macOS/Windows/Linux), and UI screenshots or recordings for visual changes.
- Ensure local checks pass before requesting review.
