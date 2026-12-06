# Tablelight

A battle-map display for in-person D&D / Pathfinder games on Linux.
The GM runs the control view on their laptop; the players see a clean map on a
second display: a TV on the wall, a monitor or TV laid flat on the table, or a projector.

Built with plain HTML/Canvas/JS (no build step) inside a thin Electron shell.

## Run

```sh
npm start            # uses XWayland so the player window can be placed on the 2nd display automatically
npm run start:wayland  # native Wayland; drag the player window to the TV yourself, then press F
```

On Arch the system `electron` package is enough. Otherwise run `npm install` first.

No Electron? `npm run web`, then open http://localhost:8642/gm.html in Chromium/Firefox.
**Open player display** pops up a window: drag it to the TV and press **F** for fullscreen.

## Maps you can load
- **Images**: png / jpg / webp, and **animated maps** (.webm, .mp4, animated .gif).
- **Universal VTT** files (`.dd2vtt`, `.uvtt`, `.df2vtt`) from Dungeondraft, DungeonFog and others.
  Imports the grid size, walls, doors and light sources.
- **Foundry VTT scenes**: in Foundry, right-click a scene → *Export Data*, then use **Import Foundry scene…**.
  Brings in the walls (including windows, one-way walls and secret doors), doors, lights, tiles (overhead tiles become roofs), tokens, grid, darkness and token-vision setting.
  Images are read from your Foundry `Data` folder (auto-detected, or set it via *Change…*). Otherwise select
  the .json together with its image files, or drop them on the window all at once.

## Using it

1. Drop a map image on the GM window (or **Load map image…**). The map starts fully fogged.
2. **Align grid**: zoom in, choose the tool and drag a box over one printed square. Fine-tune in *Grid*.
3. **Open player display**: pick the TV in the dropdown first. Status turns green when it's connected.
4. Reveal areas with the **Reveal** brush or **Rev. box** as the party explores. Ctrl+Z undoes fog changes.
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

### Grids
Square, or hex in either orientation (rows = pointy-top, columns = flat-top), as in Foundry: the hex size is the
flat-to-flat width. **Align grid** works for hexes too (drag a box tightly around one hex). Measuring counts hexes,
and the fog brush and boxes can reveal whole hexes.

### Walls, doors & dynamic vision
- Draw **walls** (W) and **doors** (D). Points snap to half-squares and existing wall ends (Shift for free placement).
- **Draw as** (in *Walls & vision*) picks what you draw: wall, **window** (vision and light pass through),
  **one-way wall**, door or **secret door**.
- **Shapes** (O) draws whole outlines at once: a round **column** (drag from the centre), a **block** (drag corner
  to corner) or a **curved wall** (drag from one end to the other, then move the mouse to bend it and click).
- **Editing**: click a wall with the Walls, Doors, Shapes or Select tool to select it (a shape selects all of its
  segments; Alt-click picks one segment, Shift-click adds more). Then, in *Walls & vision*, change its type,
  whether it blocks vision and/or light, and make it one-way or flip its side. Drag a selected wall to move it,
  or drag its yellow end points; walls joined at that point move with it. Del deletes.
- One-way walls show an arrow: vision and light pass in the arrow's direction and are blocked coming back.
  Secret doors are purple and only shown to the GM, like every door control.
- Click a door's icon with any other tool to open or close it.
- Turn on **Dynamic vision** and the player screen shows only what PC tokens can see. Explored areas stay dimmed,
  and monsters out of line of sight are hidden automatically. Per-token “Has vision” decides who counts as a PC.

### Player display controls
- **Player view** tool (V): drag to move what players see, wheel to zoom it. The blue dashed box on the
  GM map shows exactly what's on the TV.
- **Fit map** / **Match my view** / **Players follow my view**.
- **⟳ 90°**: rotate for a screen lying flat on the table.
- **Lock square size (px)**: makes each grid square a fixed size on the player screen, so 1″ minis
  fit the squares. Set it to the display's pixels-per-inch (≈80 for a 55″ 4K TV).
- **Blackout** (B): blank the player screen instantly.

### Shortcuts
| Key | Action |
|---|---|
| S / R / H | Select / Reveal brush / Hide brush |
| Shift+R / Shift+H | Reveal box / Hide box |
| W / D / O | Walls / Doors / Wall shapes |
| A / L | Templates / Lights |
| V / M / P | Player view / Measure / Ping |
| T | Toggle selected tokens/effects visible to players |
| Esc | Finish wall chain / clear selection |
| [ ] | Brush size |
| Space+drag, right-drag | Pan; wheel zooms |
| Del | Delete selected tokens, effects or wall |
| C / Shift+C | Show cover / Reveal |
| B | Blackout |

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
```
