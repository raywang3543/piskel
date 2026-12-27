# Piskel for SakuraGame

This edition of [Piskel](https://github.com/piskelapp/piskel) runs the same editor in a browser, in Electron and in a local MCP session. The editor and its [feature specifications](docs/specs/README.md) retain the upstream pixel-art workflow. See [LICENSE](LICENSE) for the Apache 2.0 license. SakuraGame changes include the launchers, shared Electron runtime, MCP integration and undo snapshot fixes.

## Start

Use Node.js 24 and pnpm 10.30.1. Keep `pnpm-lock.yaml` as the only lockfile. This editor has its own `node_modules/` and shares the pnpm store and Electron runtime with the other SakuraGame tools. On first use the launchers install dependencies from the pnpm lockfile and build the editor as needed. The first Electron launch may require a network connection. Preinstall with `pnpm install --frozen-lockfile` and `pnpm run build` before using an MCP client with a short connection timeout.

| Mode | macOS / Linux | Windows | Direct command |
| --- | --- | --- | --- |
| Local web | `./start-service.sh` | `start-service.bat` | `pnpm start` |
| Desktop | `./start-client.sh` | `start-client.bat` | `pnpm run client` |
| MCP over stdio | `node mcp/server.mjs` | `node mcp/server.mjs` | Run with the MCP client |

The web editor opens at [127.0.0.1:7012](http://127.0.0.1:7012/). Specify a port with `./start-service.sh 17012` or `start-service.bat 17012`. The launcher reports port conflicts without switching ports. Ctrl+C stops the service. `pnpm run dev` uses the same default port with source watching. `dest/prod/` contains the generated site.

Electron loads the built site from `piskel://app/` with an isolated, sandboxed renderer. It runs without the web service. Browser saves are private to each browser origin or desktop profile. Use a downloaded `.piskel` file to move an editable project between them.

## Dependency profiles

Run commands from `ThirdParty/piskel/`. The root workspace installs the runtime for Web, Electron and MCP. The build and test workspaces use the same lockfile. Launchers reuse `dest/prod/` while current. If the build is missing or the source changes, they install the build tools, rebuild and release those temporary dependencies. A failed build also releases temporary tools. MCP requests reuse the same editor without installing dependencies. A first launch from source needs access to the registry or a populated pnpm store.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Install runtime dependencies on a fresh checkout. Keep already installed tools. |
| `pnpm run build` | Rebuild the editor. A runtime-only installation returns to that profile after the build. |
| `pnpm run setup:build` | Keep Vite, TypeScript and sprite tools installed for frequent builds. `pnpm run dev` also selects this profile. |
| `pnpm run setup:dev` | Add lint and test dependencies. Test and lint scripts select this automatically. |
| `pnpm run setup:runtime` | After stopping development and test processes, remove local build and test dependencies. Preserve the built editor, pnpm store and shared Electron runtime. |

Use `pnpm run e2e` for integration tests and `pnpm run client` for the desktop editor. Electron is the supported desktop target. The former NW.js packaging commands have been retired.

## MCP

Use [mcp/mcp.json](mcp/mcp.json) with the absolute path to this checkout. Use Node directly so stdout carries only MCP messages. The server accepts local file paths with the permissions of the account running it. Use trusted clients. Existing files require `overwrite: true`. Output directories must already exist.

Each stdio connection owns a separate editor. Its first operation starts a hidden Electron window. Use `editor_window` with `{"visible":true}` to work alongside the agent in that window. Closing it hides it. The server does not take control of an unrelated window or browser tab. The session profile, browser saves, backups, palettes and preferences expire on disconnect. **Use save_project and export_palette before disconnecting.** Use `open_project` or `import_palette` to resume.

On Linux without a display, or with `PISKEL_HEADLESS=1`, the server uses headless Chromium. Install it once with `pnpm exec playwright install chromium`. This mode supports all tools except showing the desktop window. It loads the editor via a temporary loopback port. No MCP HTTP endpoint is exposed.

### Tool guide

Coordinates and indexes start at zero. The origin is top left and layer zero is the bottom layer. Paths are relative to the client's working directory unless absolute. Tool discovery provides exact schemas and allowed values.

| Area | Tools | Notes |
| --- | --- | --- |
| Project | `get_state`, `new_project`, `project_settings`, `resize_canvas`, `open_project`, `save_project` | New and open replace the current document. Native v2 files preserve layers, opacity, animation FPS and hidden frames. |
| Timeline | `frame`, `layer`, `history` | Select, add, delete, duplicate, reorder, hide/show frames, change layer opacity, rename, merge, undo and redo. |
| Drawing | `brush`, `draw`, `set_pixels`, `get_pixels`, `clear`, `selection`, `transform` | Supply a stroke list with sprite coordinates. Use rectangle, lasso or shape selection before copying. Clipboard stays inside the session. |
| Color | `current_colors`, `palette`, `import_palette`, `export_palette` | Read colors immediately, edit ordered swatches, import GPL/PAL/TXT or raster images, export GPL. |
| View | `editor_window`, `screenshot`, `preview`, `viewport`, `preferences`, `shortcuts` | Inspect actual UI or render clean PNG frames. Control zoom, grid, onion skin, tiling, preview, FPS limits and hotkeys. |
| Session | `session_saves`, `backups` | Temporary named saves and native snapshot rotation. |
| Files | `import_images`, `export_animation` | Import images, animated GIF/WebP or grid sheets. Replace a project, append frames or add a layer. Export PNG, GIF, ZIP, atlas ZIP or RGBA C header. |

Use `#RRGGBB` or `transparent`. The drawing tools are `pen`, `vertical-mirror-pen`, `paint-bucket`, `colorswap`, `eraser`, `stroke`, `rectangle`, `circle`, `move`, `shape-select`, `rectangle-select`, `lasso-select`, `lighten`, `dithering` and `colorpicker`. See [drawing modifiers](docs/specs/drawing-tools.md). Each stroke is a native undo step. For pixel arrays use `set_pixels` for one combined step.

Example calls in order, one tool per line.

```jsonl
{"name":"new_project","arguments":{"width":32,"height":32,"fps":8,"name":"Orbit"}}
{"name":"draw","arguments":{"strokes":[{"tool":"circle","points":[[4,4],[19,19]],"primary":"#efac32"},{"tool":"paint-bucket","points":[[10,10]]}]}}
{"name":"frame","arguments":{"action":"duplicate"}}
{"name":"draw","arguments":{"strokes":[{"tool":"move","points":[[10,10],[15,10]]}]}}
{"name":"preview","arguments":{"columns":2,"scale":8}}
{"name":"save_project","arguments":{"path":"Orbit.piskel"}}
{"name":"export_animation","arguments":{"format":"atlas","path":"Orbit.zip","columns":2}}
```

For Flame, unpack `sheet.png` and `sheet.json` from the atlas ZIP. Use `SpriteAnimation.fromAsepriteData(image, jsonData)` with the decoded JSON map. Each frame has a rectangle and duration in milliseconds. Use `indices` to set order, `visibleOnly` to exclude hidden frames or `layer` for one layer. The ZIP format also contains individual frames. With `splitLayers: true`, ZIP instead contains one PNG per frame per layer. Use `useLayerNames` and `prefix` to control names. Set `inline: true` for a data URI in atlas metadata.

Piskel uses a single FPS and binary pixel alpha on import. Set `fps` when importing timed media. Layer opacity remains adjustable. MCP import limits are 64 MiB, 4096 pixels per side, 1024 frames, 128 layers and 16,777,216 total pixels. The history strip width (frame width times frame count) must fit 32,767 pixels. Reduce scale or select fewer frames for large previews.

## Verification

Run `pnpm run setup:test` to verify a clean bootstrap, concurrent launches, source changes and switching profiles in an isolated directory. Run `pnpm exec playwright install chromium` once for browser tests. Use `pnpm run lint`, `pnpm run unit-tests`, `pnpm run e2e`, `pnpm run client:test` and `pnpm run mcp:test`. Run `pnpm test` for unit and integration tests together. Use `pnpm run test-ci` in Bash to run both suites even if one fails. Keep port 7012 free for the browser suite. The desktop suite uses a temporary profile. The MCP suite starts a real stdio client from another directory and exercises every tool including image and project round trips. The Electron profile is temporary for MCP and tests only.
