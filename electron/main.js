// Electron shell: one GM window, one player window, and a message relay between them.
const { app, BrowserWindow, ipcMain, protocol, net, screen, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const SRC = path.join(__dirname, '..', 'src');
const ICON = path.join(__dirname, 'icon.png');

// Serve src/ over app:// so ES modules, fetch and IndexedDB behave like a normal web origin.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let gmWin = null;
let playerWin = null;

function preferredPlayerDisplay(displayId) {
  const displays = screen.getAllDisplays();
  if (displayId != null) {
    const d = displays.find((x) => x.id === displayId);
    if (d) return d;
  }
  const primary = screen.getPrimaryDisplay();
  return displays.find((d) => d.id !== primary.id) || primary;
}

// macOS fullscreen moves a window into its own Space (so the player window would leave the GM's desktop);
// "simple" fullscreen just covers the display it is on, like on Linux and Windows.
const isMac = process.platform === 'darwin';
const setFull = (win, on) => (isMac ? win.setSimpleFullScreen(on) : win.setFullScreen(on));
const isFull = (win) => (isMac ? win.isSimpleFullScreen() : win.isFullScreen());

function placeOnDisplay(win, display) {
  const isExternal = display.id !== screen.getPrimaryDisplay().id;
  setFull(win, false);
  win.setBounds(display.bounds);
  // Only go fullscreen automatically on a second display; on a single
  // screen the GM still needs to reach their own window.
  if (isExternal) setTimeout(() => setFull(win, true), 150);
}

function createGmWindow() {
  gmWin = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'Tablelight — GM',
    icon: ICON,
    backgroundColor: '#15171c',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  gmWin.loadURL('app://local/gm.html');
  gmWin.on('closed', () => {
    gmWin = null;
    if (playerWin) playerWin.close();
  });
}

function openPlayerWindow(displayId) {
  const display = preferredPlayerDisplay(displayId);
  if (playerWin) {
    placeOnDisplay(playerWin, display);
    playerWin.focus();
    return;
  }
  playerWin = new BrowserWindow({
    ...display.bounds,
    title: 'Tablelight — Players',
    icon: ICON,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  playerWin.loadURL('app://local/player.html');
  playerWin.once('ready-to-show', () => placeOnDisplay(playerWin, display));
  playerWin.webContents.once('did-finish-load', () => placeOnDisplay(playerWin, display));
  playerWin.on('closed', () => {
    playerWin = null;
    gmWin?.webContents.send('relay', { t: 'player-closed' });
  });
}

function listDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `${d.label || 'Display ' + (i + 1)} (${d.size.width}×${d.size.height})${d.id === primaryId ? ' — primary' : ''}`,
    primary: d.id === primaryId,
  }));
}

/* ---------- Foundry VTT data folder access (read-only, for scene import) ---------- */

const FOUNDRY_DIRS = [
  path.join(os.homedir(), '.local/share/FoundryVTT/Data'),
  path.join(os.homedir(), 'foundrydata/Data'),
  path.join(os.homedir(), 'FoundryVTT/Data'),
  path.join(os.homedir(), '.var/app/net.foundryvtt.FoundryVTT/data/FoundryVTT/Data'),
  // Windows (%LOCALAPPDATA%) and macOS defaults
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'FoundryVTT', 'Data'),
  path.join(os.homedir(), 'Library', 'Application Support', 'FoundryVTT', 'Data'),
].filter(Boolean);
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4',
};

async function readFoundryFile(src, customDir) {
  if (typeof src !== 'string' || /^[a-z]+:/i.test(src)) return null; // URLs are not resolved
  const rel = decodeURIComponent(src.split(/[?#]/)[0]).replace(/^\/+/, '');
  const mime = MIME[path.extname(rel).toLowerCase()];
  if (!mime) return null;
  for (const base of [customDir, ...FOUNDRY_DIRS].filter(Boolean)) {
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(path.normalize(base) + path.sep)) continue;
    try {
      const buf = await fs.readFile(file);
      return { mime, bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    } catch { /* try next folder */ }
  }
  return null;
}

async function findFoundryDir() {
  for (const d of FOUNDRY_DIRS) {
    try { if ((await fs.stat(d)).isDirectory()) return d; } catch { /* missing */ }
  }
  return null;
}

/* ---------- Linked effect folders (read-only, for the effects library) ---------- */
// Only folders the GM picked in the folder dialog are readable; the list lives in userData.

const linksFile = () => path.join(app.getPath('userData'), 'linked-folders.json');
let links = null; // [{ id, path }]

async function loadLinks() {
  if (!links) {
    try { links = JSON.parse(await fs.readFile(linksFile(), 'utf8')).filter((l) => l && l.id && l.path); }
    catch { links = []; }
  }
  return links;
}
const saveLinks = () => fs.writeFile(linksFile(), JSON.stringify(links, null, 1));

async function listLinks() {
  return Promise.all((await loadLinks()).map(async (l) => {
    let exists = false;
    try { exists = (await fs.stat(l.path)).isDirectory(); } catch { /* missing */ }
    return { ...l, exists };
  }));
}

const MAX_SCAN = 50000;
async function scanLink(id) {
  const link = (await loadLinks()).find((l) => l.id === id);
  if (!link) return null;
  const out = [];
  async function walk(dir, rel) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_SCAN || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && MIME[path.extname(e.name).toLowerCase()] && path.extname(e.name).toLowerCase() !== '.svg') out.push(r);
    }
  }
  await walk(link.path, '');
  return out.sort();
}

async function readLinked(id, rel) {
  const link = (await loadLinks()).find((l) => l.id === id);
  if (!link || typeof rel !== 'string') return null;
  const mime = MIME[path.extname(rel).toLowerCase()];
  const base = path.normalize(link.path);
  const file = path.normalize(path.join(base, rel));
  if (!mime || !file.startsWith(base + path.sep)) return null;
  try {
    const buf = await fs.readFile(file);
    return { mime, bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  } catch {
    return null;
  }
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(SRC, decodeURIComponent(pathname)));
    if (!file.startsWith(SRC + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  // Relay messages between the two windows.
  ipcMain.on('relay', (e, msg) => {
    const target = gmWin && e.sender === gmWin.webContents ? playerWin : gmWin;
    if (target && !target.isDestroyed()) target.webContents.send('relay', msg);
  });
  ipcMain.handle('open-player', (_e, displayId) => openPlayerWindow(displayId));
  ipcMain.handle('close-player', () => playerWin?.close());
  ipcMain.handle('list-displays', () => listDisplays());
  ipcMain.handle('foundry-read', (_e, src, dir) => readFoundryFile(src, dir));
  ipcMain.handle('foundry-dir', () => findFoundryDir());
  ipcMain.handle('choose-dir', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Choose your Foundry VTT "Data" folder', properties: ['openDirectory'],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('lib-folders', () => listLinks());
  ipcMain.handle('lib-scan', (_e, id) => scanLink(id));
  ipcMain.handle('lib-read', (_e, id, rel) => readLinked(id, rel));
  ipcMain.handle('lib-unlink', async (_e, id) => {
    links = (await loadLinks()).filter((l) => l.id !== id);
    await saveLinks();
  });
  ipcMain.handle('lib-link', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Link an effects folder (e.g. an unzipped JB2A pack)', properties: ['openDirectory'],
    });
    if (r.canceled) return null;
    const p = path.normalize(r.filePaths[0]);
    await loadLinks();
    let link = links.find((l) => l.path === p);
    if (!link) {
      link = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), path: p };
      links.push(link);
      await saveLinks();
    }
    return link;
  });
  ipcMain.handle('toggle-fullscreen', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) setFull(win, !isFull(win));
  });

  const notifyDisplays = () => gmWin?.webContents.send('displays-changed', listDisplays());
  screen.on('display-added', notifyDisplays);
  screen.on('display-removed', notifyDisplays);

  createGmWindow();
});

app.on('window-all-closed', () => app.quit());
