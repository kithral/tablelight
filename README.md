# Tablelight

A battle-map display for in-person D&D / Pathfinder games, for Linux, Windows and macOS.
The GM runs the control view on their laptop; the players see a clean map on a
second display: a TV on the wall, a monitor or TV laid flat on the table, or a projector.

Built with plain HTML/Canvas/JS (no build step) inside a thin Electron shell.

Website and downloads: **https://kithral.github.io/tablelight/**

## Install

Download the file for your system from the [latest release](https://github.com/kithral/tablelight/releases/latest).

| System | File | How |
|---|---|---|
| **Windows** 10/11 | `Tablelight-<version>-windows-setup.exe` | Run the installer. Or use `…-windows-portable.exe`, which runs without installing. |
| **macOS** (Intel and Apple Silicon) | `Tablelight-<version>-mac-universal.dmg` | Open it and drag Tablelight to Applications. |
| **Debian, Ubuntu, Mint** | `Tablelight-<version>-linux-amd64.deb` | `sudo apt install ./Tablelight-*.deb` |
| **Fedora, openSUSE** | `Tablelight-<version>-linux-x86_64.rpm` | `sudo dnf install ./Tablelight-*.rpm` |
| **Arch Linux** | `tablelight-<version>-1-any.pkg.tar.zst` | `sudo pacman -U tablelight-*.pkg.tar.zst` (uses the system `electron44`; about 150 KB) |
| **Any Linux** | `Tablelight-<version>-linux-x86_64.AppImage` | `chmod +x Tablelight-*.AppImage`, then run it. |

**The Windows and macOS builds are not code-signed yet**, so the first launch shows a warning:
- **Windows**: SmartScreen says “Windows protected your PC”. Click **More info → Run anyway**.
- **macOS**: the app is blocked the first time. Open **System Settings → Privacy & Security**, scroll down and
  click **Open Anyway** next to Tablelight (or right-click the app → **Open**). You only need to do this once.

On Arch you can also build the package from a checkout: `cd packaging/arch && makepkg -si`.

On Linux with Wayland, the installed app starts through XWayland so the player window can be placed on the second
display automatically. `tablelight --ozone-platform=wayland` runs native Wayland (drag the player window to the
TV yourself, then press **F**).

Scenes, the effects library and settings are kept per user: `~/.config/Tablelight` on Linux,
`%APPDATA%\Tablelight` on Windows and `~/Library/Application Support/Tablelight` on macOS.

## Run from source

```sh
npm install          # downloads Electron (on Arch the system `electron` package is enough; skip this)
npm start            # Linux: uses XWayland so the player window can be placed on the 2nd display automatically
npm run start:wayland  # Linux, native Wayland: drag the player window to the TV yourself, then press F
```

On Windows and macOS `npm start` works the same; the Wayland options are simply ignored there.

No Electron? `npm run web`, then open http://localhost:8642/gm.html in Chromium/Firefox.
**Open player display** pops up a window: drag it to the TV and press **F** for fullscreen. (Placing the window
on the TV automatically, linked effect folders and reading the Foundry folder need the desktop app.)

## Building packages

`npm run dist` builds the packages for the system you're on into `dist/` (`electron-builder`; a
development-only dependency, the app itself has none). Releases are built by GitHub Actions
(`.github/workflows/release.yml`): pushing a tag `vX.Y.Z` that matches `package.json` and the PKGBUILD builds
every package above on Linux, Windows and macOS runners and attaches them to a draft release.

## Maps you can load
- **Images**: png / jpg / webp, and **animated maps** (.webm, .mp4, animated .gif).
- **Universal VTT** files (`.dd2vtt`, `.uvtt`, `.df2vtt`) from Dungeondraft, DungeonFog and others.
  Imports the grid size, walls, doors and light sources.
- **Foundry VTT scenes**: in Foundry, right-click a scene → *Export Data*, then use **Import Foundry scene…**.
  Brings in the walls (including windows, one-way walls and secret doors), doors, lights, tiles (overhead tiles become roofs), tokens, grid, darkness and token-vision setting.
  Untick **Import tokens from Foundry scenes** to bring in just the map and its walls, doors, lights and tiles.
  Images are read from your Foundry `Data` folder (auto-detected in the usual places on Linux, Windows and macOS,
  or set it via *Change…*). Otherwise select
  the .json together with its image files, or drop them on the window all at once.

## Using it

1. Drop a map image on the GM window (or **Load map image…**). The map starts fully fogged.
2. **Align grid**: zoom in, choose the tool and drag a box over one printed square. Fine-tune in *Grid*.
3. **Open player display**: pick the TV in the dropdown first. Status turns green when it's connected.
4. Reveal areas with the **Reveal** brush or **Rev. box** as the party explores (Ctrl+Z undoes fog changes),
   or switch **Fog of war** to **Auto** and let the PCs' line of sight reveal the map (see below).
5. Add PCs and monsters (monsters start *hidden from players*; untick to reveal them).
   Drop extra images on the map to turn them into tokens.

### Title cover & animated reveal
- **Cover** (C) puts a title card over the player display: your own image, or a generated card with the scene
  name and a subtitle. Set up the map underneath while the players look at the title.
- **Reveal ▶** (Shift+C) removes it with the animation chosen in *Cover & reveal*: flames burning the cover away,
  double doors sliding open from the middle, an iris, a rising curtain, or a fade. Duration is adjustable.

### Hiding and revealing tokens and effects
- The 👁 / ⊘ button next to each token or effect toggles whether players can see it.
- Select several (Shift-click, or drag a box with the Select tool), then press **T** or use *Reveal sel.* / *Hide sel.*
- **Alt+click** a token on the map flips it instantly. Players see tokens fade in and out.

### Effects & lighting (Foundry-style)
- **Templates** (A): circle, cone, line, cube. Drag from the origin; Alt+wheel resizes, Shift+wheel rotates.
- **Image / video effects**: fire, magic circles, etc. Drop a video, or Shift-drop an image, onto the map.
  Each has a layer (below tokens / above tokens / **roof**, which fades while a PC is underneath), opacity and blend mode.
- **Darkness** slider plus **lights** (L) and token-carried light (torch, lantern, …). Lights are blocked by walls.
- **Weather**: rain, snow, mist, embers.

### Effects library
Your own effects, kept once and usable in every scene (*Effects library* panel):
- **+ Add files…** or **+ Add folder…**: images, animated GIFs and videos. Transparent `.webm` works best
  (e.g. JB2A-style effect packs). With a folder, subfolder names become categories (`Fire`, `Magic / Circles`).
- **+ Link folder (no copying)…** (desktop app): use a big pack such as an unzipped JB2A module where it sits on
  disk. Linking 2,000 effects takes seconds; thumbnails are made as you scroll and then kept. Folders are rescanned
  at start-up (or with ⟳), so new files appear and deleted ones go. ✕ unlinks a folder without touching its files.
  For JB2A, link its `Library` folder: categories become e.g. `3rd Level / Fireball`.
- **Colour variants** are one tile: effects that differ only in colour (`…_Regular_Blue`, `…_Dark_Purple`) or
  length (`…_30ft`) show colour dots and e.g. “5 lengths”. Click a dot, or use *Variant* in the editor; the tile
  remembers the colour you last used. Searching `fireball blue` shows the blue one. Packs' own `_Thumb` pictures
  are used as tile pictures instead of showing up as effects.
- **Snap effects to the grid** (on by default): image and video effects land like tokens, centred on a square
  or on a grid corner depending on their size in squares (hexes: the hex centre), when placed, moved or resized.
  Sizes are whole squares (Alt+wheel: one square per notch). Hold **Alt** while placing or dropping a move to
  put one anywhere.
- **Area**: while placing, and when selected, the dotted line outlines the squares the effect covers. A
  **circle** (e.g. an aura 6 squares across from the caster) covers the squares whose centres are inside it, so
  the outline steps around the circle along the grid lines (hexes the same way). Auto makes round pictures
  circles and long ones (beams) a plain box; choose Circle, Square or Box per effect or as a library default.
- **To library** (in the effect editor) saves an effect already on the map, with its size, blend, layer and opacity.
- **Place**: click an effect, then click the map (Shift-click places several, Esc stops), or drag it onto the map.
- Select an effect in the library to rename it, set its category and its default size (in squares), opacity,
  layer and blend (also for linked effects; kept when the folder is rescanned). Changes apply to every colour of
  a grouped effect; the size only to variants of the same length. Search matches every word in
  names and categories (`fireball orange`), and the menu next to it shows one folder or only added effects.
- **Export library… / Import library…** move added effects to another computer as one `.tlib.json` file.
  Linked folders aren't exported: link the same pack on the other computer.

Each scene keeps its own copy of the effects placed in it, so scenes still export and load on their own.

### Grids
Square, or hex in either orientation (rows = pointy-top, columns = flat-top), as in Foundry: the hex size is the
flat-to-flat width. **Align grid** works for hexes too (drag a box tightly around one hex). Measuring counts hexes,
and the fog brush and boxes can reveal whole hexes.

### Fog of war: off, manual or auto
Choose the mode in the *Fog of war* panel:
- **Off**: players see the whole map.
- **Manual**: you reveal areas with the brushes and boxes.
- **Auto**: players see everything any PC token (“Has vision”) has a clear line to, stopped by walls. Vision is
  shared by the whole party, like a physical map on the table. Explored areas stay dimmed (*Remember explored
  areas*), and monsters out of sight are hidden automatically.
  - When **Darkness** is 50% or more, each PC sees only up to its own **Sees in darkness (ft)** range (default
    60 ft, 0 for no darkvision), plus any lit area it can see: lights, torches carried by tokens, lit rooms
    across a dark hall. Within that range the darkness is lifted to dim light on the player screen.
  - The brushes still work in Auto, for revealing extra areas by hand.
  - **Hidden tokens with vision see too.** Playing with minis? Add one PC token, tick *Hidden from players*,
    and move it with the party: the map is revealed around it, but the players never see the token. (Their
    screen only gets its position and vision range.) Untick *Has vision* on a token to stop it revealing.

### Walls, doors & vision
- Draw **walls** (W) and **doors** (D). Points snap to half-squares and existing wall ends (Shift for free placement).
- **Draw as** (in *Walls & vision*) picks what you draw: wall, **window** (vision and light pass through),
  **one-way wall**, door or **secret door**.
- **Shapes** (O) draws whole outlines at once: a round **column** (drag from the centre), a **block** (drag corner
  to corner) or a **curved wall** (drag from one end to the other, then move the mouse to bend it and click).
- **Editing**: click a wall with the **Select** tool to select it (a shape selects all of its segments; Alt-click
  picks one segment, Shift-click adds more). The drawing tools always draw, so new walls can start on an existing one. Then, in *Walls & vision*, change its type,
  whether it blocks vision and/or light, and make it one-way or flip its side. Drag a selected wall to move it,
  or drag its yellow end points; walls joined at that point move with it. Del deletes.
- One-way walls show an arrow: vision and light pass in the arrow's direction and are blocked coming back.
  Secret doors are purple and only shown to the GM, like every door control.
- Click a door's icon with any other tool to open or close it.
- Walls, windows and one-way walls shape what the PCs see when Fog of war is set to **Auto**.

### Player display controls
- The **blue dashed box** on the GM map shows exactly what's on the player screen, with the area outside it
  shaded. Its label says how many squares fit (e.g. `37.7 × 21.2 squares (1″)`). It shows before the player
  display is connected too, using the last known screen size.
- **Slide the player view** around a big map: with the **Select** tool, drag the blue box by its edge or label.
  With the **Player view** tool (V), drag anywhere, click to centre the player screen there, or use the arrow
  keys to move it one square (Shift: five). The wheel zooms it unless squares are locked.
  The player screen glides to the new position instead of jumping.
- **Fit map** / **Match my view** / **Players follow my view**.
- **Show tokens on the player screen**: untick when the players use minis on the screen. No tokens are shown
  to them; tokens with *Has vision* (hidden ones too) still reveal the map in Auto fog.
- **⟳ 90°**: rotate for a screen lying flat on the table.
- **Blackout** (B): blank the player screen instantly.

### 1-inch squares for miniatures
**No TV connected yet?** Tick **Simulate the TV** (Player display panel). It fills in a 42″ 1920×1080 TV
with 1-inch squares if nothing is set, or uses the size and resolution you've entered. The blue box shows the
TV's real table area, and the player window (on any monitor) shows a scaled-down copy of exactly what the TV
will show. Untick it once the real TV is connected, then do the steps below.

1. Open the player display fullscreen on the TV. Tablelight reads and remembers its resolution and display
   scaling. Planning without the TV connected? Type its **Resolution** instead (e.g. 1920 × 1080).
2. Tell it the screen's physical size, one of two ways (*Player screen size from*):
   - **Diagonal**: the size on the box, e.g. `42`. A 42″ 1080p screen works out at 52.5 pixels per inch.
   - **Measuring bar** (most accurate): click **Show measuring bar**, measure the white bar on the TV end to end
     with a tape measure, and type its length. This also accounts for TVs that enlarge HDMI input.
3. Tick **1-inch grid squares**. It applies to every scene, so each map you open is at table scale.
4. Hold a ruler to a square. If it isn't exactly 1″, type what it measures into **Ruler check** and the
   size is corrected.
5. Set the TV's picture size to *Just Scan*, *Screen Fit*, *1:1* or *Original* if it has it, so the edges
   of the map aren't cut off.

**Square size (px)** shows the result; typing your own value there overrides the automatic setting.
The screen's size, resolution and the 1-inch setting are remembered on this computer. The blue box on the GM
map uses them even when the TV isn't connected, so you can plan which part of a big map goes on the table.
Only a fullscreen player window updates the remembered resolution, so a test window on another monitor won't.

### Shortcuts
| Key | Action |
|---|---|
| S / R / H | Select / Reveal brush / Hide brush |
| Shift+R / Shift+H | Reveal box / Hide box |
| W / D / O | Walls / Doors / Wall shapes |
| A / L | Templates / Lights |
| V / M / P | Player view / Measure / Ping |
| Arrow keys (Player view tool) | Move the player screen one square (Shift: five) |
| T | Toggle selected tokens/effects visible to players |
| Esc | Finish wall chain / clear selection |
| [ ] | Brush size |
| Space+drag, right-drag | Pan; wheel zooms |
| Del | Delete selected tokens, effects or wall |
| C / Shift+C | Show cover / Reveal |
| B | Blackout |

## Memory
Big Foundry maps are large once decoded (a 6750×8100 map is about 200 MB), so Tablelight keeps them lean:
the player screen decodes each picture only as sharp as it is actually shown there (sharper again if you
zoom the players in), token pictures are decoded at most 512 px per square, and fog undo steps are stored
compressed. The files themselves stay full size.

## Data
Scenes autosave to the app's local storage (IndexedDB). **Export…** writes a single `.tmap.json`
file (map, tokens and fog embedded) for backups or moving between machines.

## Layout
```
electron/main.js     windows, display placement, GM↔player message relay
electron/preload.js  tiny bridge API
src/gm.html, js/gm.js          GM controls
src/player.html, js/player.js  player display (renders only what the GM sends)
src/js/board.js      shared scene model, fog mask, rendering
src/js/vision.js     walls, doors, line-of-sight polygons
src/js/importers.js  Universal VTT + Foundry scene import (checked against Foundry v14 source)
src/js/cover.js      title cover and reveal animations
src/js/storage.js    IndexedDB + import/export
src/js/transport.js  Electron IPC or BroadcastChannel (browser)
packaging/           Arch PKGBUILD, Linux launcher, desktop entry, SVG icon
build/icon.png       icon for the Windows, macOS and Linux builds
.github/workflows/   release builds
docs/                the website (GitHub Pages, served from main /docs)
```

## License
Tablelight is free software: you can redistribute it and/or modify it under the terms of the GNU General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at your
option) any later version. See [LICENSE](LICENSE).

Tablelight ships no third-party art. Effect packs such as JB2A, Foundry VTT modules and adventure maps you use
with it stay under their own licenses.
