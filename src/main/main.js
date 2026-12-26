'use strict';
/**
 * Electron 主进程：窗口管理 + IPC 路由。
 */
const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, protocol } = require('electron');
const path = require('path');
const fs = require('fs');

// 应用已更名为「PixelCraft mc」，但用户数据目录继续沿用旧名，
// 否则已有的设置、账号和游戏数据会在改名后"消失"。
app.setPath('userData', path.join(app.getPath('appData'), 'PixelCraft'));

const paths = require('./core/paths');
const config = require('./core/config');
const net = require('./core/net');
const mojang = require('./core/mojang');
const java = require('./core/java');
const loaders = require('./core/loaders');
const launch = require('./core/launch');
const accounts = require('./core/accounts');
const modrinth = require('./core/modrinth');
const curseforge = require('./core/curseforge');
const modpack = require('./core/modpack');
const modcheck = require('./core/modcheck');
const relocate = require('./core/relocate');
const modupdate = require('./core/modupdate');
const backup = require('./core/backup');
const support = require('./core/support');
const gamedirs = require('./core/gamedirs');
const tasks = require('./core/tasks');
const skins = require('./core/skins');
const servers = require('./core/servers');
const terracotta = require('./core/terracotta');
const easytier = require('./core/easytier');

let mainWindow = null;

// 截图预览用的私有协议：只允许读取实例 screenshots 目录里的图片
protocol.registerSchemesAsPrivileged([
  { scheme: 'pcimg', privileges: { standard: true, secure: true, stream: true } },
]);

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function registerImageProtocol() {
  protocol.handle('pcimg', async (request) => {
    try {
      const url = new URL(request.url);
      const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
      if (parts.length !== 2) return new Response('Bad Request', { status: 400 });
      const [instanceId, name] = parts;
      if (!/^[A-Za-z0-9_-]+$/.test(instanceId)) return new Response('Bad Request', { status: 400 });
      const file = backup.screenshotPath(instanceId, name);
      if (!fs.existsSync(file)) return new Response('Not Found', { status: 404 });
      const buf = await fs.promises.readFile(file);
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': IMAGE_MIME[path.extname(name).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (e) {
      return new Response(String((e && e.message) || e), { status: 400 });
    }
  });
}

function createWindow() {
  const s = config.getSettings();
  mainWindow = new BrowserWindow({
    width: s.windowWidth || 1280,
    height: s.windowHeight || 800,
    minWidth: 1000,
    minHeight: 640,
    title: 'PixelCraft mc 启动器',
    backgroundColor: '#12141a',
    frame: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('resize', () => {
    if (!mainWindow.isMaximized()) {
      const [w, h] = mainWindow.getSize();
      config.updateSettings({ windowWidth: w, windowHeight: h });
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  // 外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function send(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    // 任务窗口只关心任务相关事件，不转发游戏日志等
    if (win !== mainWindow && !TASK_WINDOW_CHANNELS.has(channel)) continue;
    try { win.webContents.send(channel, payload); } catch (e) { /* 窗口正在关闭 */ }
  }
}

/** 会广播到独立任务窗口的事件通道 */
const TASK_WINDOW_CHANNELS = new Set([
  'tasks:changed', 'task:progress', 'task:log', 'task:files',
]);

let taskWindow = null;

/** 打开（或聚焦）独立的任务窗口 */
function openTaskWindow() {
  if (taskWindow && !taskWindow.isDestroyed()) {
    if (taskWindow.isMinimized()) taskWindow.restore();
    taskWindow.show();
    taskWindow.focus();
    return true;
  }
  taskWindow = new BrowserWindow({
    width: 720,
    height: 560,
    minWidth: 460,
    minHeight: 320,
    title: '任务中心 · PixelCraft mc',
    backgroundColor: '#0e0f11',
    frame: false,
    show: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  taskWindow.loadFile(path.join(__dirname, '..', 'renderer', 'tasks.html'));
  taskWindow.once('ready-to-show', () => taskWindow.show());
  taskWindow.on('closed', () => { taskWindow = null; });
  taskWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  return true;
}

/* ---------------- 下载设置 ---------------- */

/** 把设置里的下载相关项应用到网络层 */
function applyNetSettings() {
  const s = config.getSettings();
  net.setMirror(s.mirror || 'auto');
  net.setAutoFallback(s.autoMirrorFallback !== false);
  net.setProxy(s.proxy || '');
  net.setHostLimit(s.hostConcurrency || 8);
  return s;
}

/** 自动选源模式下，先并发测一遍各镜像速度，下载时就能直接走最快的源 */
async function prepareNet(signal) {
  if (net.mirrorName() !== 'auto') return;
  try { await net.rankMirrors({ signal }); } catch (e) { /* 测速失败不影响下载 */ }
}

/* ---------------- 事件转发 ---------------- */

function setupEventForwarding() {
  terracotta.on((ev) => send('tc:event', ev));
  easytier.on((ev) => send('et:event', ev));
  tasks.onChange((list) => send('tasks:changed', list));
}

/* ---------------- IPC ---------------- */

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e), code: e && e.code, aborted: !!(e && e.aborted) };
    }
  });
}

/**
 * 登记一个可取消任务，并在结束后收尾。
 * 进度上报做了节流：大批量下载时每完成一个文件都会触发回调，
 * 不节流会把渲染进程和任务中心刷爆，反而拖慢下载。
 */
function startTask(taskId, title, opts = {}) {
  const t = tasks.create(taskId, title, opts);
  const INTERVAL = 120;
  let lastSent = 0;
  let lastStage = null;
  let pending = null;
  let timer = null;
  let fileDirty = false;
  let fileTimer = null;

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending) return;
    const p = pending;
    pending = null;
    lastSent = Date.now();
    send('task:progress', { taskId, ...p });
    tasks.update(taskId, {
      done: p.done,
      total: p.total,
      text: p.text,
      stage: p.stage,
      bytesDone: p.bytesDone,
      bytesTotal: p.bytesTotal,
    });
  };

  /** 文件明细变化频繁，单独节流后推送，不占用主进度通道 */
  const flushFiles = () => {
    if (fileTimer) { clearTimeout(fileTimer); fileTimer = null; }
    if (!fileDirty) return;
    fileDirty = false;
    const t2 = tasks.get(taskId);
    if (!t2) return;
    send('task:files', {
      taskId,
      activeFiles: t2.activeFiles.map((f) => ({ ...f })),
      recentFiles: t2.recentFiles.slice(-200).map((f) => ({ ...f })),
    });
  };
  const markFilesDirty = () => {
    fileDirty = true;
    if (!fileTimer) {
      fileTimer = setTimeout(flushFiles, 180);
      if (fileTimer.unref) fileTimer.unref();
    }
  };

  // 下载池按 signal 找到这个回调，把文件级事件挂到任务上
  net.setFileSink(t.signal, (type, name, info) => {
    if (type === 'start') tasks.fileStart(taskId, { name, size: info.size });
    else if (type === 'progress') tasks.fileProgress(taskId, name, info.bytes, info.size);
    else if (type === 'end') tasks.fileEnd(taskId, name, info);
    markFilesDirty();
  });

  return {
    taskId,
    signal: t.signal,
    report: (p) => {
      if (!p || typeof p !== 'object') return;
      pending = p;
      const now = Date.now();
      const important = p.stage !== lastStage || (p.total && p.done === p.total);
      if (important || now - lastSent >= INTERVAL) {
        lastStage = p.stage || lastStage;
        flush();
        return;
      }
      lastStage = p.stage || lastStage;
      if (!timer) {
        timer = setTimeout(flush, INTERVAL - (now - lastSent));
        if (timer.unref) timer.unref();
      }
    },
    /** 任务日志：转发到界面（任务中心可展开查看） */
    log: (text) => {
      if (!text) return;
      send('task:log', { taskId, text: String(text) });
    },
    finish: (status, error) => {
      flush();
      flushFiles();
      net.setFileSink(t.signal, null);
      tasks.finish(taskId, status, error);
    },
  };
}

function requireInstance(id) {
  const inst = config.getInstance(id);
  if (!inst) throw new Error('实例不存在');
  return inst;
}

/** 写进备份包里的实例信息 */
function instanceMeta(inst) {
  return {
    instanceName: inst.name,
    mcVersion: inst.mcVersion || inst.versionId,
    loader: inst.loader,
  };
}

function setupIpc() {
  /* ---- 应用 ---- */
  handle('app:info', () => {
    const active = paths.gameDirById(paths.activeGameDirId());
    return {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      paths: {
        root: paths.P.root,
        instances: paths.P.instances,
        gameDir: active.path,
        gameDirName: active.name,
        backups: paths.P.backups,
        versions: paths.P.versions,
        assets: paths.P.assets,
        libraries: paths.P.libraries,
        skins: paths.P.skins,
        terracotta: paths.P.terracotta,
        easytier: paths.P.easytier,
        logs: paths.P.logs,
      },
    };
  });

  handle('app:openPath', (p) => { shell.openPath(p); return true; });
  handle('app:openExternal', (url) => { shell.openExternal(url); return true; });
  handle('app:reveal', (p) => { shell.showItemInFolder(p); return true; });
  handle('app:copy', (text) => { clipboard.writeText(String(text || '')); return true; });

  handle('app:selectFile', async (opts = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: opts.title || '选择文件',
      properties: ['openFile'],
      filters: opts.filters || [{ name: '所有文件', extensions: ['*'] }],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  handle('app:selectDirectory', async (opts = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: opts.title || '选择目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  handle('app:selectSave', async (opts = {}) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: opts.title || '保存文件',
      defaultPath: opts.defaultPath,
      filters: opts.filters || [{ name: '所有文件', extensions: ['*'] }],
    });
    return res.canceled ? null : res.filePath;
  });

  /* ---- 窗口控制 ---- */
  // 按发出请求的窗口来操作，任务窗口的按钮才不会误关主窗口
  const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender) || mainWindow;
  ipcMain.on('win:minimize', (event) => { const w = senderWindow(event); if (w) w.minimize(); });
  ipcMain.on('win:maximize', (event) => {
    const w = senderWindow(event);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  ipcMain.on('win:close', (event) => { const w = senderWindow(event); if (w) w.close(); });

  /* ---- 任务窗口 ---- */
  handle('tasks:openWindow', () => openTaskWindow());
  handle('tasks:files', (id) => {
    const t = tasks.get(id);
    if (!t) return { activeFiles: [], recentFiles: [] };
    return {
      activeFiles: t.activeFiles.map((f) => ({ ...f })),
      recentFiles: t.recentFiles.slice(-200).map((f) => ({ ...f })),
    };
  });

  /* ---- 设置 ---- */
  handle('settings:get', () => config.getSettings());
  handle('settings:update', (patch) => {
    const s = config.updateSettings(patch || {});
    applyNetSettings();
    return s;
  });

  /* ---- 游戏数据目录 ---- */
  handle('paths:info', () => relocate.rootInfo());
  handle('paths:open', () => shell.openPath(paths.appRoot()));
  handle('paths:pick', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择游戏数据目录',
      defaultPath: paths.appRoot(),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选择此目录',
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });
  handle('paths:migrate', async ({ target, removeSource }) => {
    const task = startTask(`migrate-${Date.now()}`, '迁移游戏数据目录');
    try {
      const res = await relocate.migrateRoot(target, {
        signal: task.signal,
        onProgress: task.report,
        removeSource: removeSource !== false,
      });
      task.finish('done');
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  /* ---- 游戏目录 ---- */
  handle('gamedirs:list', () => gamedirs.list());
  handle('gamedirs:add', (payload) => gamedirs.add(payload || {}));
  handle('gamedirs:update', (payload) => gamedirs.update(payload || {}));
  handle('gamedirs:remove', (payload) => gamedirs.remove(payload || {}));
  handle('gamedirs:activate', ({ id }) => gamedirs.activate(id));
  handle('gamedirs:open', ({ id }) => {
    const d = gamedirs.get(id);
    fs.mkdirSync(d.path, { recursive: true });
    shell.openPath(d.path);
    return d.path;
  });

  /* ---- 任务中心 ---- */
  handle('tasks:list', () => tasks.list());
  handle('tasks:cancel', (id) => tasks.cancel(id));
  handle('tasks:clear', () => { tasks.clearFinished(); return true; });

  /* ---- 版本 ---- */
  handle('versions:list', async (opts) => {
    applyNetSettings();
    return mojang.listVersions(opts || {});
  });
  handle('versions:installed', () => mojang.listInstalled());
  handle('versions:verify', ({ id }) => mojang.verifyVersion(id));

  handle('versions:install', async ({ id, url }) => {
    applyNetSettings();
    const task = startTask(`install-${id}-${Date.now()}`, `安装 ${id}`);
    try {
      await prepareNet(task.signal);
      await mojang.installVersion(id, {
        url,
        concurrency: config.getSettings().concurrency || 12,
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish('done');
      return { taskId: task.taskId, id };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('loaders:list', () => loaders.LOADERS);
  handle('loaders:versions', async (loader) => {
    if (loader === 'fabric' || loader === 'quilt') return loaders.listLoaderVersions(loader);
    return [];
  });
  handle('loaders:forgeVersions', async ({ loader, mcVersion }) => loaders.listForgeVersions(loader, mcVersion));

  handle('loaders:install', async ({ loader, mcVersion, loaderVersion }) => {
    applyNetSettings();
    const task = startTask(`loader-${loader}-${mcVersion}-${Date.now()}`, `安装 ${loader} ${mcVersion}`);
    try {
      await prepareNet(task.signal);
      const res = await loaders.installLoader(loader, mcVersion, loaderVersion,
        task.report,
        task.log,
        { signal: task.signal, concurrency: config.getSettings().concurrency || 12 });
      task.finish('done');
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  /* ---- 实例 ---- */
  handle('instances:list', () => gamedirs.withDirInfo(gamedirs.activeInstances()));
  handle('instances:get', (id) => {
    const inst = config.getInstance(id);
    return inst ? { ...inst, dirInfo: gamedirs.dirInfo(inst) } : null;
  });
  handle('instances:selected', () => {
    const inst = gamedirs.selectedInstance();
    return inst ? { ...inst, dirInfo: gamedirs.dirInfo(inst) } : null;
  });
  handle('instances:select', (id) => {
    const inst = gamedirs.selectInstance(id);
    return { ...inst, dirInfo: gamedirs.dirInfo(inst) };
  });

  const blankInstance = (payload) => ({
    name: payload.name || '新建实例',
    versionId: payload.versionId,
    mcVersion: payload.mcVersion || payload.versionId,
    loader: payload.loader || 'vanilla',
    loaderVersion: payload.loaderVersion || '',
    icon: payload.icon || 'grass',
    createdAt: Date.now(),
    maxMemory: payload.maxMemory || 0,
    minMemory: payload.minMemory || 0,
    width: payload.width || 0,
    height: payload.height || 0,
    accountId: payload.accountId || null,
    skinFile: payload.skinFile || null,
    autoJoin: payload.autoJoin || null,
    jvmArgs: payload.jvmArgs || '',
    gameArgs: payload.gameArgs || '',
  });

  handle('instances:create', (payload) => {
    const id = `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const inst = { id, ...blankInstance(payload), ...gamedirs.normalizeNewInstance(payload) };
    paths.ensureInstanceDir(inst);
    const saved = config.addInstance(inst);
    return { ...saved, dirInfo: gamedirs.dirInfo(saved) };
  });

  handle('instances:update', ({ id, patch, moveFiles }) => {
    const inst = config.getInstance(id);
    if (!inst) throw new Error('实例不存在');

    const rest = { ...(patch || {}) };
    const dirPatch = {};
    for (const k of ['gameDirId', 'customDir', 'isolated']) {
      if (k in rest) { dirPatch[k] = rest[k]; delete rest[k]; }
    }

    let dirChange = null;
    if (Object.keys(dirPatch).length) {
      dirChange = gamedirs.updateInstanceDir(id, dirPatch, { moveFiles: !!moveFiles });
    }
    if (Object.keys(rest).length) config.updateInstance(id, rest);

    const saved = config.getInstance(id);
    return { ...saved, dirInfo: gamedirs.dirInfo(saved), dirChange };
  });

  handle('instances:remove', ({ id, deleteFiles }) => {
    const inst = config.getInstance(id);
    config.removeInstance(id);
    if (deleteFiles && inst) {
      // 共用目录与其他实例共享、自定义目录可能是用户自己的文件夹，都不删
      if (paths.instanceDirMode(inst) === 'isolated') {
        try { fs.rmSync(paths.resolveInstanceDir(inst), { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }
    backup.removeInstanceBackups(id);
    return true;
  });

  handle('instances:duplicate', ({ id, name }) => {
    const src = config.getInstance(id);
    if (!src) throw new Error('实例不存在');
    const newId = `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    // 副本不使用自定义目录，否则会与原实例共用同一份数据
    const inst = { ...src, id: newId, name: name || `${src.name} 副本`, createdAt: Date.now(), customDir: null };
    const from = paths.resolveInstanceDir(src);
    const to = paths.ensureInstanceDir(inst);
    const skip = new Set(['saves', 'logs', 'crash-reports', 'natives', 'screenshots']);
    if (from !== to && fs.existsSync(from)) {
      for (const entry of fs.readdirSync(from)) {
        if (skip.has(entry)) continue;
        try {
          fs.cpSync(path.join(from, entry), path.join(to, entry), { recursive: true, force: true });
        } catch (e) { /* 单项失败不阻断 */ }
      }
    }
    const saved = config.addInstance(inst);
    return { ...saved, dirInfo: gamedirs.dirInfo(saved) };
  });

  handle('instances:dir', (id) => paths.ensureInstance(id));
  handle('instances:openDir', (id) => { shell.openPath(paths.ensureInstance(id)); return true; });

  handle('instances:launch', async ({ id, server, quickPlaySingleplayer }) => {
    applyNetSettings();
    const inst = config.getInstance(id);
    if (!inst) throw new Error('实例不存在');
    if (launch.isRunning()) throw new Error('已有游戏正在运行');

    // 启动前自动备份世界（可在「存档」页或设置里开启）
    if (config.getSettings().autoBackupBeforeLaunch) {
      const btask = startTask(`autobackup-${id}-${Date.now()}`, `启动前备份 · ${inst.name}`, { cancelable: false });
      try {
        const res = backup.backupAllWorlds(id, {
          keep: config.getSettings().backupKeep || 5,
          meta: instanceMeta(inst),
          onProgress: btask.report,
        });
        if (res.created.length) {
          send('task:log', { taskId: btask.taskId, text: `已自动备份 ${res.created.length} 个世界` });
        }
        if (res.failed.length) {
          btask.finish('error', new Error(`${res.failed.length} 个世界备份失败：${res.failed[0].error}`));
        } else {
          btask.finish('done');
        }
      } catch (e) {
        btask.finish('error', e);
      }
    }

    const taskId = `launch-${id}-${Date.now()}`;
    let quickPlayMultiplayer = null;
    if (server) {
      const parsed = servers.parseHost(server);
      quickPlayMultiplayer = parsed.port === 25565 ? parsed.host : `${parsed.host}:${parsed.port}`;
    }

    const res = await launch.launch(inst, {
      server: server ? servers.parseHost(server) : null,
      quickPlayMultiplayer,
      quickPlaySingleplayer: quickPlaySingleplayer || null,
      onProgress: (p) => send('task:progress', { taskId, ...p }),
      onLog: (l) => send('game:log', l),
      onExit: (payload) => send('game:exit', payload),
    });

    // 启动后自动收起窗口
    if (config.getSettings().closeAfterLaunch && mainWindow) {
      mainWindow.hide();
    }
    return { taskId, pid: res.pid };
  });

  handle('launch:preview', async ({ id }) => {
    const inst = config.getInstance(id);
    if (!inst) throw new Error('实例不存在');
    const cmd = await launch.buildLaunchCommand(inst, {});
    return {
      java: cmd.java,
      mainClass: cmd.mainClass,
      jvmArgs: cmd.jvmArgs,
      gameArgs: cmd.gameArgs,
      gameDir: cmd.gameDir,
      account: { name: cmd.account.name, type: cmd.account.type },
    };
  });

  handle('launch:preflight', async ({ id }) => {
    const inst = config.getInstance(id);
    if (!inst) throw new Error('实例不存在');
    return launch.preflight(inst);
  });

  handle('game:kill', () => { launch.killGame(); return true; });
  handle('game:running', () => launch.isRunning());

  /* ---- 账号 ---- */
  handle('accounts:list', () => ({
    accounts: config.getAccounts(),
    selected: config.getSelectedAccountId(),
  }));
  handle('accounts:select', (id) => { config.setSelectedAccount(id); return true; });
  handle('accounts:addOffline', (name) => accounts.addOfflineAccount(name));
  handle('accounts:remove', (id) => { config.removeAccount(id); return true; });

  handle('accounts:msBegin', () => accounts.beginMicrosoftLogin());
  handle('accounts:msPoll', async ({ deviceCode, interval, expiresIn }) => {
    const acc = await accounts.pollMicrosoftLogin(deviceCode, interval, expiresIn, (t) => send('auth:tick', t));
    return acc;
  });
  handle('accounts:msRefresh', (id) => accounts.refreshMicrosoftAccount(id));
  handle('accounts:msClientInfo', () => accounts.clientIdInfo());
  handle('accounts:msBrowserLogin', async () => {
    const task = startTask(`ms-browser-${Date.now()}`, '微软网页登录');
    try {
      const acc = await accounts.loginWithBrowser({
        signal: task.signal,
        openUrl: (url) => shell.openExternal(url),
        onProgress: task.report,
      });
      task.finish('done');
      return acc;
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('accounts:yggLogin', ({ apiRoot, username, password }) => accounts.yggAuthenticate(apiRoot, username, password));
  handle('accounts:yggRefresh', (id) => accounts.yggRefresh(id));
  handle('accounts:skinSites', () => accounts.SKIN_SITES);

  /* ---- 皮肤管理 ---- */
  handle('accounts:skinInfo', ({ accountId }) => accounts.skinInfo(accountId));
  handle('accounts:setCape', ({ accountId, capeId }) => accounts.setMicrosoftCape(accountId, capeId));
  handle('accounts:clearCape', ({ accountId }) => accounts.clearMicrosoftCape(accountId));
  handle('accounts:resetSkin', ({ accountId }) => accounts.resetMicrosoftSkin(accountId));
  handle('accounts:yggSiteSkins', ({ accountId }) => accounts.yggSiteSkins(accountId));
  handle('accounts:yggSiteApplySkin', ({ accountId, skinId, endpoint }) => accounts.yggSiteApplySkin(accountId, skinId, endpoint));

  /* ---- 资源中心 ---- */
  handle('res:search', (opts) => modrinth.search(opts || {}));
  handle('res:project', (id) => modrinth.getProject(id));
  handle('res:versions', ({ projectId, gameVersion, loader }) => modrinth.listVersions(projectId, { gameVersion, loader }));
  handle('res:install', async ({ instanceId, projectId, versionId, type, gameVersion, loader, withDependencies }) => {
    const task = startTask(`res-${projectId}-${Date.now()}`, '下载资源');
    try {
      const res = await modrinth.installWithDependencies(instanceId, projectId, versionId, {
        type,
        gameVersion,
        loader,
        withDependencies: withDependencies !== false,
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish('done');
      return { taskId: task.taskId, installed: res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });
  handle('res:installed', ({ instanceId, type }) => modrinth.listInstalled(instanceId, type));
  handle('res:setEnabled', ({ instanceId, type, fileName, enabled }) => modrinth.setEnabled(instanceId, type, fileName, enabled));
  handle('res:remove', ({ instanceId, type, fileName }) => modrinth.removeFile(instanceId, type, fileName));
  handle('res:openFolder', ({ instanceId, type }) => modrinth.openFolder(instanceId, type));
  handle('res:types', () => ({ types: modrinth.TYPE_DIR, labels: modrinth.TYPE_LABEL }));

  /* ---- 模组体检 ---- */
  handle('mods:scan', ({ instanceId }) => {
    const inst = config.getInstance(instanceId);
    if (!inst) throw new Error('实例不存在');
    return modcheck.scanMods(instanceId, inst.loader);
  });

  /* ---- 模组更新 ---- */
  handle('mods:checkUpdates', async ({ instanceId }) => {
    const inst = requireInstance(instanceId);
    const task = startTask(`modcheck-${Date.now()}`, `检查模组更新 · ${inst.name}`);
    try {
      const res = await modupdate.checkUpdates(instanceId, {
        mcVersion: inst.mcVersion || inst.versionId,
        loader: inst.loader,
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish('done');
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('mods:applyUpdates', async ({ instanceId, selections, installedProjectIds }) => {
    const inst = requireInstance(instanceId);
    const task = startTask(`modupdate-${Date.now()}`, `更新模组 · ${inst.name}`);
    try {
      const res = await modupdate.applyUpdates(instanceId, selections || [], {
        mcVersion: inst.mcVersion || inst.versionId,
        loader: inst.loader,
        installedProjectIds: installedProjectIds || [],
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish(res.failed.length ? 'error' : 'done', res.failed.length ? new Error(`${res.failed.length} 项失败`) : null);
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  /* ---- 世界备份 ---- */
  handle('worlds:list', ({ instanceId }) => {
    requireInstance(instanceId);
    return backup.listWorlds(instanceId);
  });

  handle('backups:list', ({ instanceId }) => {
    requireInstance(instanceId);
    return backup.listBackups(instanceId);
  });

  handle('backups:create', ({ instanceId, world, note }) => {
    const inst = requireInstance(instanceId);
    const task = startTask(`backup-${Date.now()}`, `备份世界 · ${world}`);
    try {
      const created = backup.createBackup(instanceId, world, {
        note: note || '',
        kind: 'manual',
        meta: instanceMeta(inst),
        onProgress: task.report,
      });
      task.finish('done');
      return { taskId: task.taskId, backup: created };
    } catch (e) {
      task.finish('error', e);
      throw e;
    }
  });

  handle('backups:restore', ({ instanceId, file }) => {
    const inst = requireInstance(instanceId);
    const task = startTask(`restore-${Date.now()}`, `恢复世界 · ${inst.name}`, { cancelable: false });
    try {
      const res = backup.restoreBackup(instanceId, file, { meta: instanceMeta(inst), onProgress: task.report });
      task.finish('done');
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish('error', e);
      throw e;
    }
  });

  handle('backups:remove', ({ instanceId, file }) => {
    requireInstance(instanceId);
    return backup.removeBackup(instanceId, file);
  });

  handle('backups:export', async ({ instanceId, file }) => {
    requireInstance(instanceId);
    const dest = await dialog.showSaveDialog(mainWindow, {
      title: '导出备份',
      defaultPath: file,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (dest.canceled || !dest.filePath) return null;
    return backup.exportBackup(instanceId, file, dest.filePath);
  });

  handle('backups:import', async ({ instanceId }) => {
    const inst = requireInstance(instanceId);
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择备份文件',
      properties: ['openFile'],
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return backup.importBackupFile(instanceId, res.filePaths[0], { meta: instanceMeta(inst) });
  });

  handle('backups:openDir', ({ instanceId }) => {
    requireInstance(instanceId);
    const dir = backup.backupDir(instanceId);
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
    return dir;
  });

  /* ---- 截图 ---- */
  handle('shots:list', ({ instanceId }) => {
    requireInstance(instanceId);
    return backup.listScreenshots(instanceId);
  });

  handle('shots:remove', ({ instanceId, name }) => {
    requireInstance(instanceId);
    return backup.removeScreenshot(instanceId, name);
  });

  handle('shots:openDir', ({ instanceId }) => {
    requireInstance(instanceId);
    const dir = backup.screenshotsDir(instanceId);
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
    return dir;
  });

  handle('shots:reveal', ({ instanceId, name }) => {
    requireInstance(instanceId);
    shell.showItemInFolder(backup.screenshotPath(instanceId, name));
    return true;
  });

  /* ---- 诊断包 ---- */
  handle('support:bundle', async () => {
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
    const dest = await dialog.showSaveDialog(mainWindow, {
      title: '导出诊断包',
      defaultPath: `PixelCraft mc-诊断包-${stamp}.zip`,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (dest.canceled || !dest.filePath) return null;

    const task = startTask(`bundle-${Date.now()}`, '生成诊断包', { cancelable: false });
    try {
      const [javaList, runtimes] = await Promise.all([
        java.detectJava().catch(() => []),
        Promise.resolve().then(() => java.listRuntimes()).catch(() => []),
      ]);
      const res = support.buildBundle({
        destFile: dest.filePath,
        appVersion: app.getVersion(),
        settings: config.getSettings(),
        instances: config.getInstances(),
        selectedInstance: (config.getSelectedInstance() || {}).id || null,
        accounts: config.getAccounts(),
        javaList,
        runtimes,
      });
      task.finish('done');
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish('error', e);
      throw e;
    }
  });

  /* ---- CurseForge ---- */
  handle('cf:search', (opts) => curseforge.search(opts || {}));
  handle('cf:project', (id) => curseforge.getProject(id));
  handle('cf:files', ({ projectId, gameVersion, loader }) => curseforge.listFiles(projectId, { gameVersion, loader }));
  handle('cf:install', async ({ instanceId, projectId, fileId, type, withDependencies }) => {
    const task = startTask(`cf-${projectId}-${Date.now()}`, '下载资源（CurseForge）');
    try {
      const res = await curseforge.installWithDependencies(instanceId, projectId, fileId, {
        type,
        withDependencies: withDependencies !== false,
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish('done');
      return { taskId: task.taskId, installed: res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  /* ---- 整合包 ---- */
  handle('modpack:inspect', ({ file }) => modpack.inspectPack(file));

  handle('modpack:importFile', async ({ file, name, includeOptional }) => {
    applyNetSettings();
    const task = startTask(`pack-${Date.now()}`, '导入整合包');
    try {
      await prepareNet(task.signal);
      const res = await modpack.importFromFile(file, {
        name,
        includeOptional: !!includeOptional,
        signal: task.signal,
        concurrency: config.getSettings().concurrency || 12,
        onProgress: task.report,
        onLog: task.log,
      });
      task.finish(res.failed && res.failed.length ? 'error' : 'done',
        res.failed && res.failed.length ? new Error(`${res.failed.length} 个文件下载失败，可在实例上点「重试下载」`) : null);
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('modpack:importModrinth', async ({ projectId, versionId, name }) => {
    applyNetSettings();
    const task = startTask(`pack-${projectId}-${Date.now()}`, '导入整合包');
    try {
      await prepareNet(task.signal);
      const res = await modpack.importFromModrinth(projectId, versionId, {
        name,
        signal: task.signal,
        concurrency: config.getSettings().concurrency || 12,
        onProgress: task.report,
        onLog: task.log,
      });
      task.finish(res.failed && res.failed.length ? 'error' : 'done',
        res.failed && res.failed.length ? new Error(`${res.failed.length} 个文件下载失败，可在实例上点「重试下载」`) : null);
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('modpack:importCurseForge', async ({ projectId, fileId, name, includeOptional }) => {
    applyNetSettings();
    const task = startTask(`pack-cf-${projectId}-${Date.now()}`, '导入整合包（CurseForge）');
    try {
      await prepareNet(task.signal);
      const res = await modpack.importFromCurseForge(projectId, fileId, {
        name,
        includeOptional: !!includeOptional,
        signal: task.signal,
        concurrency: config.getSettings().concurrency || 12,
        onProgress: task.report,
        onLog: task.log,
      });
      task.finish(res.failed && res.failed.length ? 'error' : 'done',
        res.failed && res.failed.length ? new Error(`${res.failed.length} 个文件下载失败，可在实例上点「重试下载」`) : null);
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('modpack:retry', async ({ instanceId }) => {
    applyNetSettings();
    const task = startTask(`pack-retry-${instanceId}-${Date.now()}`, '补下整合包文件');
    try {
      await prepareNet(task.signal);
      const res = await modpack.retryFailed(instanceId, {
        signal: task.signal,
        concurrency: config.getSettings().concurrency || 12,
        onProgress: task.report,
      });
      task.finish(res.failed && res.failed.length ? 'error' : 'done',
        res.failed && res.failed.length ? new Error(`仍有 ${res.failed.length} 个文件失败`) : null);
      return { taskId: task.taskId, ...res };
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });

  handle('modpack:export', async ({ instanceId, includeSaves }) => {
    const inst = config.getInstance(instanceId);
    if (!inst) throw new Error('实例不存在');
    const safeName = String(inst.name).replace(/[\\/:*?"<>|]/g, '_');
    const dest = await dialog.showSaveDialog(mainWindow, {
      title: '导出整合包',
      defaultPath: `${safeName}.mrpack`,
      filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }],
    });
    if (dest.canceled || !dest.filePath) return null;
    return modpack.exportPack(instanceId, dest.filePath, { includeSaves: !!includeSaves });
  });

  /* ---- 皮肤 ---- */
  handle('skins:featured', () => skins.FEATURED);
  handle('skins:lookup', (user) => skins.lookupPlayer(user));
  handle('skins:history', (user) => skins.lookupHistory(user));
  handle('skins:list', () => skins.listSkins());
  handle('skins:download', ({ url, name }) => skins.downloadSkin(url, name));
  handle('skins:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择皮肤 PNG',
      properties: ['openFile'],
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    });
    if (res.canceled) return null;
    return skins.importSkin(res.filePaths[0]);
  });
  handle('skins:delete', (file) => skins.deleteSkin(file));
  handle('skins:apply', ({ accountId, file, model }) => skins.applySkinToAccount(accountId, file, model));

  /* ---- 服务器 ---- */
  handle('servers:list', () => servers.listServers());
  handle('servers:add', ({ name, address }) => servers.addServer(name, address));
  handle('servers:remove', (id) => servers.removeServer(id));
  handle('servers:update', ({ id, patch }) => servers.updateServer(id, patch));
  handle('servers:ping', (address) => servers.ping(address));

  /* ---- 联机：陶瓦 ---- */
  handle('tc:status', () => terracotta.getStatus());
  handle('tc:start', async () => {
    const task = startTask(`tc-${Date.now()}`, '启动联机核心', { cancelable: false });
    try {
      const st = await terracotta.start(task.report);
      task.finish('done');
      return st;
    } catch (e) {
      task.finish('error', e);
      throw e;
    }
  });
  handle('tc:stop', () => terracotta.stop());
  handle('tc:reset', () => terracotta.reset());
  handle('tc:host', ({ player, room }) => terracotta.hostRoom({ player, room }));
  handle('tc:join', ({ room, player }) => terracotta.joinRoom(room, { player }));
  handle('tc:meta', () => terracotta.meta());
  handle('tc:log', () => terracotta.fetchLog());
  handle('tc:nodes', () => ({
    defaults: terracotta.DEFAULT_NODES,
    custom: config.getSettings().terracottaNodes || [],
  }));
  handle('tc:setNodes', (nodes) => config.updateSettings({ terracottaNodes: nodes }));

  /** 节点测速：返回按延迟排序的结果 */
  handle('tc:testNodes', async ({ nodes } = {}) => {
    const list = Array.isArray(nodes) && nodes.length
      ? nodes
      : [...terracotta.DEFAULT_NODES, ...(config.getSettings().terracottaNodes || [])];
    return net.measureNodes(list);
  });

  /** 联机环境自检 */
  handle('tc:diagnose', async () => {
    const status = terracotta.getStatus();
    const items = [];
    items.push({
      name: '联机核心',
      ok: status.running,
      message: status.running ? `运行中（端口 ${status.port}）` : '未启动',
    });
    const st = status.state || {};
    if (status.running) {
      items.push({
        name: '房间状态',
        ok: st.state !== 'exception',
        message: terracotta.STATE_TEXT[st.state] || st.state || '未知',
      });
      if (st.difficulty) {
        items.push({
          name: '连接难度',
          ok: st.difficulty === 'EASIEST' || st.difficulty === 'SIMPLE',
          message: `${terracotta.DIFFICULTY_TEXT[st.difficulty] || st.difficulty}（越低越容易直连成功）`,
        });
      }
    }
    const nodes = await net.measureNodes(terracotta.DEFAULT_NODES);
    const okNodes = nodes.filter((n) => n.ok);
    items.push({
      name: '公共节点',
      ok: okNodes.length > 0,
      message: okNodes.length
        ? `${okNodes.length}/${nodes.length} 个可用，最快 ${okNodes[0].latency} ms`
        : '所有公共节点都连不上，请检查网络或防火墙',
    });
    return { ok: items.every((i) => i.ok), items, nodes };
  });

  /* ---- 联机：EasyTier ---- */
  handle('et:config', () => config.getSettings().easytier);
  handle('et:setConfig', (patch) => config.updateSettings({ easytier: patch || {} }).easytier);
  handle('et:start', async (opts) => {
    const task = startTask(`et-${Date.now()}`, '启动 EasyTier', { cancelable: false });
    try {
      const res = await easytier.start({ ...(opts || {}), onProgress: task.report });
      task.finish('done');
      return res;
    } catch (e) {
      task.finish('error', e);
      throw e;
    }
  });
  handle('et:stop', () => easytier.stop());
  handle('et:peers', () => easytier.peers());
  handle('et:node', () => easytier.node());
  handle('et:running', () => easytier.isRunning());
  handle('et:logs', () => easytier.getLogs());

  /* ---- Java ---- */
  handle('java:detect', () => java.detectJava());
  handle('java:runtimes', () => java.listRuntimes());
  handle('java:download', async ({ component }) => {
    const task = startTask(`java-${Date.now()}`, '下载 Java 运行时');
    try {
      const res = await java.downloadRuntime(component || 'java-runtime-delta', {
        signal: task.signal,
        onProgress: task.report,
      });
      task.finish('done');
      return res;
    } catch (e) {
      task.finish(e && e.aborted ? 'cancelled' : 'error', e);
      throw e;
    }
  });
  /** 按已安装的游戏版本检测所需 Java */
  handle('java:inspect', async ({ versionId } = {}) => {
    if (versionId) {
      try {
        return await java.inspectForVersion(mojang.resolveVersion(versionId));
      } catch (e) {
        throw new Error(`读取版本 ${versionId} 失败：${e.message}`);
      }
    }
    // 未指定版本：汇总所有已装版本，取最高 Java 需求
    const installed = mojang.listInstalled();
    const perVersion = installed.map((v) => {
      const need = (v.javaVersion && v.javaVersion.majorVersion) || 8;
      return {
        versionId: v.id,
        need,
        component: (v.javaVersion && v.javaVersion.component) || java.componentForMajor(need),
      };
    });
    const need = perVersion.reduce((m, x) => Math.max(m, x.need), 8);
    const component = java.componentForMajor(need);
    const info = await java.inspectForVersion({ id: '-', javaVersion: { majorVersion: need, component } });
    return { ...info, versionId: null, perVersion };
  });
  /** 探测任意 Java 路径是否可用 */
  handle('java:probe', async ({ path: p }) => {
    if (!p || !fs.existsSync(p)) throw new Error('文件不存在');
    const info = await java.probeJava(p);
    if (!info) throw new Error('无法识别为有效的 Java 可执行文件');
    return info;
  });
  /** 删除已下载的运行时 */
  handle('java:removeRuntime', async ({ component, version }) => {
    const base = paths.P.runtime;
    const dir = path.join(base, component, version);
    if (!dir.startsWith(base) || !fs.existsSync(dir)) throw new Error('运行时不存在');
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  });
}

/* ---------------- 生命周期 ---------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    paths.ensureAll();
    registerImageProtocol();
    applyNetSettings();
    prepareNet(); // 后台测速，不阻塞启动
    setupIpc();
    setupEventForwarding();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    terracotta.stop().catch(() => {});
    easytier.stop().catch(() => {});
    launch.killGame();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    terracotta.stop().catch(() => {});
    easytier.stop().catch(() => {});
  });
}
