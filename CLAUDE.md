# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Tablelight: a battle-map display for in-person tabletop RPGs. The GM window (laptop) controls the scene; a separate player window (TV/projector/table screen) shows only what the GM sends. Plain HTML/Canvas/ES modules with **no build step, no bundler, no runtime npm dependencies**, inside a thin Electron shell. Runs on Linux, Windows and macOS. `README.md` documents user-facing features and shortcuts; keep it current when features change.

## Commands

```sh
npm start              # Electron via XWayland (auto-places player window on 2nd display)
npm run start:wayland  # native Wayland (player window must be dragged manually, F = fullscreen)
npm run web            # no Electron: static server on http://localhost:8642/gm.html (PORT env overrides)
npm run dist           # packages for the current OS into dist/ (needs `npm install`)
```

On Arch the system `electron` package suffices; otherwise `npm install` first. There are no tests, linter or build configured. Verify changes by running the app (the `web` mode is quickest; the player window opens from the GM UI).

## Packaging and releases

Two packaging paths:
- **Arch**: `packaging/arch/PKGBUILD` builds from the checkout on top of the system `electron44` (launcher `packaging/tablelight.sh`, desktop entry, SVG icon). If the Electron major changes, update `depends` and the launcher.
- **Everything else**: `electron-builder` (dev-only dependency; config in `package.json` → `build`) makes AppImage/deb/rpm, Windows NSIS + portable, and a universal macOS dmg/zip from `build/icon.png`. `npm run dist` builds for the current OS. No signing certificates: Windows is unsigned, macOS is ad-hoc signed (`mac.identity: "-"`).

`electron/icon.png` (window icon) and `build/icon.png` are rendered from `packaging/tablelight.svg`. The app is GPL-3.0-or-later (`LICENSE`, `package.json`, PKGBUILD, README); no per-file license headers.

To release: bump `version` in `package.json` and `pkgver` in the PKGBUILD together, merge, then push a tag `vX.Y.Z` on `main`. `.github/workflows/release.yml` checks the versions match, builds on GitHub-hosted Linux/Windows/macOS runners plus an Arch container, and creates a **draft** release with every file; add notes and publish it with `gh release edit --draft=false`. Running the workflow by hand builds without releasing. The website is `docs/index.html` (GitHub Pages from `main` `/docs`, no build); its download links come from the GitHub releases API by file-name suffix, so keep `artifactName` patterns in step with it. Platform-specific code lives in `electron/main.js` (`setFull` uses simple fullscreen on macOS; `FOUNDRY_DIRS` covers Linux, Windows and macOS).

## Workflow

Trunk-based: no `develop` branch. Each change goes on a short-lived branch off `main` (e.g. `feat/wall-editing`), into a PR, and is rebase-merged to `main` so the conventional commit messages land as-is. Commits reference a GitHub issue (`gh issue create` one if none exists).

## Architecture

**Two renderers, one scene model.** `src/js/board.js` holds the shared scene model (`emptyScene()`, grid/hex math, `Fog` mask class, `render()`), used by both `gm.js` (all editing/tools/UI) and `player.js` (passive display). `vision.js` computes wall/door line-of-sight polygons consumed by `board.js` rendering.

**GM is authoritative; player is dumb.** The player never holds hidden data. `gm.js` filters before sending: `visibleTokens()`/`visibleEffects()` drop anything with `hidden`, and `playerScene()` builds the sanitized scene. Any new scene field that might be secret must be filtered there, not in the player.

**Message protocol** (`{ t: <type>, ... }` objects):
- GM → player: `full` (whole sanitized scene + assets + fog bytes), `assets` (incremental binaries, tracked via `sentAssets`), `objects`, `patch`, `fogop` (incremental brush/box op replayed on the player's `Fog`), `fogfull`, `view`, `ping`, `measure`, `blackout`, `cover`, `reveal`.
- Player → GM: `hello`, `size` (player canvas dimensions, used to draw the player-view box on the GM map), `bye`; Electron main also emits `player-closed`.
- Adding a new message type means handling it in the `switch (msg.t)` in `player.js` and, if it's state the player needs on reconnect, including it in `sendFull()`.

**Transport** (`transport.js`): under Electron, `window.tabletop` (from `electron/preload.js`) relays messages through the main process (`ipcMain 'relay'`); in a plain browser it falls back to `BroadcastChannel('tabletop-map')`. Code must work in both modes. Electron-only features (display selection, Foundry `Data` folder reads via `foundryRead`/`foundryDir`/`chooseDir`) must degrade when `window.tabletop` is absent.

**Electron main** (`electron/main.js`) serves `src/` over a privileged `app://local/` scheme so ES modules, fetch and IndexedDB behave like a normal origin. It manages the GM and player windows, display placement, and file access for Foundry imports. `tools/serve.js` is the equivalent for browser mode (`src/` only, path-traversal guarded).

**Assets and persistence.** Binary media (map, token images, effect videos, cover image) live in an in-memory `assets` Map keyed by `assetId` (`{ mime, bytes }`); scene objects reference them by `assetId`. `storage.js` autosaves to IndexedDB (scene JSON + asset Blobs + fog bytes) and exports/imports a self-contained `.tmap.json` (base64 assets). When adding an object type that references media, update `usedAssetIds()` in `storage.js` and `playerAssetIds()` in `gm.js`.

**Memory**: `decodeMedia(asset, { maxSide, scale })` can decode still images smaller and tags the result with `natural` (full size) and `k` (factor); never assume `mediaSize()` of a decoded picture is its file's size. The GM decodes token-only pictures capped (`tokenDecode`, 512 px per square). The player keeps the raw files (`raw`) and `ensureResolution()` decodes each picture at what its screen needs (`neededScale`: drawn size × view scale × dpr × 1.5), re-decoding on view/objects changes. Fog undo snapshots are PNG blobs.

**Effects library**: a second IndexedDB store (`library`, DB version 2, `storage.js`) shared by all scenes; records hold the file as a Blob, a thumbnail data URL and placement defaults. Placing one copies the file into the scene's `assets` under `lib-<libraryId>`, so scenes stay self-contained. Linked folders (Electron only): records carry `link: { folder, rel }` instead of a blob, ids are `lnk:<folder>:<rel>` so rescans keep edits, and `electron/main.js` only reads inside folders picked in its dialog (list in `userData/linked-folders.json`). Get an item's bytes through `libraryAsset()` in `gm.js`. Tiles group colour/length variants by `variantOf()` (JB2A naming: `Name_01_Regular_Blue_30ft_WxH`); a group shares edits, except size, which is per length. Image effects snap with `snapEffect()`/`snapPoint()` (per-axis odd/even like `snapToken`), are sized in whole squares, and outline the cells they cover via `effectArea`/`areaCells`/`drawArea` in `board.js` (`e.area`: circle | square | none, unset = auto by aspect ratio).

**Importers** (`importers.js`): Universal VTT (`.dd2vtt`/`.uvtt`/`.df2vtt`) and Foundry scene JSON exports, mapping walls/doors/lights/tiles/tokens/grid into the scene model. Foundry semantics were checked against Foundry v14 source; overhead tiles become `roof`-layer effects.

**Walls** (`vision.js` header documents the shape): `sight`/`light` say what a segment blocks (`light` missing = same as `sight`, for old saves), `dir` makes it one-way using Foundry's side convention (`wallSide`), `door` 2 = secret door, and `group` ties together the segments of a column/block/curve drawn with the Shapes tool. Presets for the GM menus are `WALL_KINDS` in `gm.js`.

**Fog of war modes** are stored as `scene.fogEnabled` (painted fog mask) + `scene.vision.enabled` (Auto); the GM menu maps Off/Manual/Auto onto them. In Auto, `sightRegions()` (`board.js`) works out party vision as *regions*: lists of polygons whose overlap is visible (a PC's line of sight ∩ a light's lit area). Use `canSee`/`fillRegions` (`vision.js`) on them, never treat them as plain polygons. Vision sources (`visionSources`) are all tokens with vision, hidden ones included; the player gets those it isn't sent as tokens (hidden, or the `playerTokens` pref "minis mode" is off) as `scene.seers` stubs (position, size, visionRange, light only) via `playerSeers()` in `gm.js`. `visibilityPolygon` uses a uniform-grid ray caster (`gridCaster`) for > 64 segments; light shadows are cached on the light's steady radius (`L.base`), not the flickering one. At `DARK_AT` darkness or more, sight is capped at each token's `visionRange` (ft) plus lit areas. The GM computes exploration and sends it as a `regions` fog op.

**Grids**: `grid.type` is `'square' | 'hexRows'` (pointy-top) `| 'hexCols'` (flat-top); hex `size` is the flat-to-flat width and `(ox, oy)` is the centre of hex 0,0. Use the grid helpers in `board.js` (`snapToken`, `cellCenter`, `hexCenter`, `measure`, …) instead of assuming square cells.
