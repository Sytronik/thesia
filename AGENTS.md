# Repository Guidelines

See the README for [development commands and UI tests](README.md#development) and the [repository layout](README.md#repository-layout).

## Build and test

- Build Desktop and VS Code in separate Cargo invocations to isolate their BLAS features.
- Use `npm run clean` only for an intentional reset. It removes dependencies as well as generated files.
- Prefer deterministic audio fixtures from `samples/` for tests.

## Code conventions

- In the desktop UI, prefer `src/*` for cross-directory imports and relative paths for colocated files.
- Preserve `dB` in identifiers, even in `snake_case` (e.g., `gain_dB`). Suppress naming lints only at the affected declaration.
- Keep `*.module.scss` beside components. In components and mixins, use semantic variables defined in `colors.scss` instead of referencing `color-system.scss` directly.
- When adding or renaming a `#[tauri::command]`, update its TypeScript wrappers and types in `apps/desktop/src/api/`.
- Keep Pixi initialization, resize, render, and teardown explicit. Skip idle frame work unless visible state needs updating.

## Pull requests

- Before opening a PR, run `cargo test --workspace && npm run check && npm run test:unit && npm run build && npm run test:vscode`.
- Summarize behavior changes, link any related issue, note platform implications, and include screenshots or recordings for visual changes.
