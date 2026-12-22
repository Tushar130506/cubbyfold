import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } from 'electron';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Journal } from './core/journal.js';
import { Sorter } from './core/sorter.js';
import { Store, rulesKey } from './core/store.js';
import { Auto } from './core/auto.js';
import { folderProblem, look } from './core/files.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const PAGE = pathToFileURL(here('./ui/index.html')).href;
const EVERY = 30_000;

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch((error) => { dialog.showErrorBox('Cubbyfold could not start', String(error?.message ?? error)); app.exit(1); });

async function start() {
  app.setAppUserModelId('app.cubbyfold.desktop');
  const data = app.getPath('userData');
  const store = new Store(join(data, 'settings.json'));
  const journal = new Journal(join(data, 'journal.jsonl'));
  const sorter = new Sorter(journal);
  const auto = new Auto({ store, journal, sorter });
  const previews = new Map(); // folder id -> the preview now on screen
  let window = null, tray = null, quitting = false;

  // One change to people's files at a time.
  let queue = Promise.resolve();
  const inTurn = (work) => { const result = queue.then(work); queue = result.catch(() => {}); return result; };

  await sorter.recover();

  /* ---------- What the window may ask for. Nothing else is reachable from it. ---------- */
  const shown = (id, planId) => {
    const p = previews.get(id);
    if (!p || p.plan.id !== planId) throw new Error('The preview is out of date. Check again first.');
    if (p.key !== rulesKey(store.folder(id).rules)) throw new Error('The rules changed. Check again first.');
    return p;
  };
  const addFolder = (path) => {
    const problem = folderProblem(path);
    if (problem) throw new Error(problem);
    return store.add(path).id;
  };
  const actions = {
    state: async () => ({
      version: app.getVersion(), notice: store.notice, paused: store.data.paused, login: app.getLoginItemSettings().openAtLogin, packaged: app.isPackaged,
      folders: await Promise.all(store.data.folders.map(async (f) => ({ id: f.id, path: f.path, name: basename(f.path), rules: f.rules, auto: f.auto, missing: !(await look(f.path).catch(() => null))?.isDirectory() }))),
    }),
    addDownloads: () => addFolder(app.getPath('downloads')),
    chooseFolder: async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: 'Choose a folder to sort', properties: ['openDirectory'] });
      return canceled ? null : addFolder(filePaths[0]);
    },
    removeFolder: (id) => { store.remove(id); previews.delete(id); },
    saveRules: (id, rules) => { if (!Array.isArray(rules) || rules.length > 200) throw new Error('Those rules could not be read.'); store.setRules(id, rules); previews.delete(id); },
    preview: async (id) => {
      const folder = store.folder(id), key = rulesKey(folder.rules);
      const plan = await sorter.preview(folder.path, folder.rules);
      previews.set(id, { plan, key });
      return { id: plan.id, moves: plan.moves.map(({ from, to, folder: into, rule, renamed }) => ({ from, to, folder: into, rule, renamed })), left: plan.left };
    },
    sort: (id, planId) => inTurn(async () => {
      const { plan } = shown(id, planId);
      previews.delete(id); // a preview can be used once
      return sorter.sort(plan);
    }),
    setAuto: (id, on, planId) => { store.setAuto(id, on === true, on ? shown(id, planId).key : null); if (on) setTimeout(tick, 500); },
    undo: (batchId) => inTurn(() => sorter.undo(batchId)),
    history: (id) => sorter.history(store.folder(id).path).slice(0, 200),
    setPaused: (on) => { store.data.paused = on === true; store.save(); drawTray(); },
    setLogin: (on) => app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] }),
    openFolder: async (id) => { const why = await shell.openPath(store.folder(id).path); if (why) throw new Error('Windows could not open that folder.'); },
  };
  ipcMain.handle('cubbyfold', async (event, name, ...args) => {
    if (event.senderFrame?.url !== PAGE || !Object.hasOwn(actions, name)) return { error: 'Not allowed' };
    try { return { value: await actions[name](...args) }; } catch (error) { return { error: error.message }; }
  });

  /* ---------- Window and tray ---------- */
  session.defaultSession.setPermissionRequestHandler((_, __, answer) => answer(false));
  app.on('web-contents-created', (_, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
  });
  Menu.setApplicationMenu(null);
  const icon = nativeImage.createFromPath(here('./ui/icon.png'));

  function open() {
    if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
    window = new BrowserWindow({
      width: 1120, height: 780, minWidth: 720, minHeight: 520, icon, title: 'Cubbyfold', backgroundColor: '#faf7ef', show: false,
      webPreferences: { preload: here('./preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    window.once('ready-to-show', () => window.show());
    window.on('close', (event) => {
      // Keep working in the tray only if something is switched on to work.
      if (!quitting && store.data.folders.some((f) => f.auto)) { event.preventDefault(); window.hide(); }
    });
    window.on('closed', () => { window = null; });
    window.loadURL(PAGE);
  }
  function drawTray() {
    tray ??= new Tray(icon.resize({ width: 16, height: 16 }));
    tray.setToolTip(store.data.paused ? 'Cubbyfold: automatic sorting is paused' : 'Cubbyfold');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Cubbyfold', click: open },
      { label: 'Pause automatic sorting', type: 'checkbox', checked: store.data.paused, click: (item) => { actions.setPaused(item.checked); window?.webContents.send('changed'); } },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
  }
  drawTray();
  tray.on('click', open);
  app.on('second-instance', open);
  app.on('window-all-closed', () => app.quit());
  let settled = false;
  app.on('before-quit', (event) => {
    quitting = true;
    if (settled) return;
    event.preventDefault(); // let a sort in progress finish its files
    queue.then(() => { settled = true; journal.close(); app.quit(); });
  });

  async function tick() {
    if (quitting) return;
    const sorted = await inTurn(() => (quitting ? [] : auto.tick())).catch(() => []);
    if (sorted.length) window?.webContents.send('changed');
  }
  setInterval(tick, EVERY);
  tick();

  const hidden = process.argv.includes('--hidden') && store.data.folders.some((f) => f.auto);
  if (!hidden) open();
}
