'use strict';
/**
 * 世界备份与截图：
 * - 备份：把 saves/<世界> 打包成 zip 存到 <游戏根目录>/backups/<实例ID>/
 * - 恢复：先给当前世界做一份「恢复前」备份，再清空并解压
 * - 截图：列出实例 screenshots 目录里的图片，供界面浏览
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { P, instanceDir } = require('./paths');

const META_ENTRY = 'pixelcraft-backup.json';
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

/* ---------------- 工具 ---------------- */

function savesDir(instanceId) {
  return path.join(instanceDir(instanceId), 'saves');
}

function screenshotsDir(instanceId) {
  return path.join(instanceDir(instanceId), 'screenshots');
}

function backupDir(instanceId) {
  return path.join(P.root, 'backups', instanceId);
}

/** 只允许单层目录名，防止越界 */
function assertName(name, label = '名称') {
  const v = String(name || '');
  if (!v || v === '.' || v === '..' || /[\\/:*?"<>|]/.test(v) || v.includes('..')) {
    throw new Error(`非法的${label}：${name}`);
  }
  return v;
}

function safeJoin(base, rel) {
  const target = path.normalize(path.join(base, rel));
  const root = path.normalize(base);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`备份内存在非法路径：${rel}`);
  }
  return target;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function fileSafe(name) {
  return String(name || 'world').replace(/[\\/:*?"<>|]/g, '_').slice(0, 64) || 'world';
}

/** 递归统计目录大小与文件数 */
function dirStats(dir) {
  let size = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        try { size += fs.statSync(full).size; files++; } catch (e) { /* 忽略读不到的文件 */ }
      }
    }
  }
  return { size, files };
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

/* ---------------- 世界 ---------------- */

function listWorlds(instanceId) {
  const dir = savesDir(instanceId);
  const out = [];
  if (!fs.existsSync(dir)) return out;

  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isDirectory()) continue;
    const level = path.join(full, 'level.dat');
    const hasLevelDat = fs.existsSync(level);
    const stats = dirStats(full);
    let lastPlayed = 0;
    try { lastPlayed = hasLevelDat ? fs.statSync(level).mtimeMs : st.mtimeMs; } catch (e) { lastPlayed = st.mtimeMs; }
    out.push({
      name,
      path: full,
      hasLevelDat,
      size: stats.size,
      files: stats.files,
      lastPlayed,
      backups: 0,
    });
  }

  const backups = listBackups(instanceId);
  const count = new Map();
  for (const b of backups) count.set(b.world, (count.get(b.world) || 0) + 1);
  for (const w of out) w.backups = count.get(w.name) || 0;

  return out.sort((a, b) => b.lastPlayed - a.lastPlayed);
}

/* ---------------- 备份 ---------------- */

function readMetaFromZip(zip) {
  const entry = zip.getEntry(META_ENTRY);
  if (!entry) return null;
  try { return JSON.parse(entry.getData().toString('utf8')); } catch (e) { return null; }
}

function sidecarPath(zipFile) {
  return zipFile.replace(/\.zip$/i, '.json');
}

function writeSidecar(zipFile, meta) {
  try { fs.writeFileSync(sidecarPath(zipFile), JSON.stringify(meta, null, 2), 'utf8'); } catch (e) { /* 附带信息写失败不影响备份 */ }
}

/**
 * 给某个世界创建备份。
 * opts: { note, kind: 'manual' | 'auto' | 'pre-restore', meta: { instanceName, mcVersion, loader }, onProgress }
 */
function createBackup(instanceId, worldName, opts = {}) {
  const { onProgress = () => {}, kind = 'manual', note = '', meta = {} } = opts;
  const name = assertName(worldName, '世界名称');
  const worldDir = path.join(savesDir(instanceId), name);
  if (!fs.existsSync(worldDir)) throw new Error(`世界不存在：${name}`);
  if (!fs.existsSync(path.join(worldDir, 'level.dat'))) {
    throw new Error(`「${name}」不是有效的世界目录（缺少 level.dat）`);
  }

  const dir = backupDir(instanceId);
  fs.mkdirSync(dir, { recursive: true });
  let fileName = `${fileSafe(name)}__${stamp()}.zip`;
  let dest = path.join(dir, fileName);
  for (let n = 1; fs.existsSync(dest); n++) {
    fileName = `${fileSafe(name)}__${stamp()}-${n}.zip`;
    dest = path.join(dir, fileName);
  }

  onProgress({ stage: 'backup', done: 0, total: 1, text: `正在备份世界「${name}」` });
  const stats = dirStats(worldDir);

  const zip = new AdmZip();
  zip.addLocalFolder(worldDir);
  const record = {
    world: name,
    instanceId,
    instanceName: meta.instanceName || '',
    mcVersion: meta.mcVersion || '',
    loader: meta.loader || '',
    kind,
    note: String(note || '').slice(0, 200),
    createdAt: Date.now(),
    size: stats.size,
    files: stats.files,
  };
  zip.addFile(META_ENTRY, Buffer.from(JSON.stringify(record, null, 2), 'utf8'));
  zip.writeZip(dest);

  const full = { ...record, file: fileName, path: dest, zipSize: fs.statSync(dest).size };
  writeSidecar(dest, full);
  onProgress({ stage: 'backup', done: 1, total: 1, text: `世界「${name}」备份完成` });
  return full;
}

function listBackups(instanceId) {
  const dir = backupDir(instanceId);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const fileName of fs.readdirSync(dir)) {
    if (!/\.zip$/i.test(fileName)) continue;
    const full = path.join(dir, fileName);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }

    let meta = readJsonFile(sidecarPath(full));
    if (!meta || meta.file !== fileName) {
      // 附带信息缺失或过期：从备份包内读取并补写
      try {
        const zip = new AdmZip(full);
        const inner = readMetaFromZip(zip) || {};
        meta = { ...inner, file: fileName, path: full, zipSize: st.size };
        if (!meta.world) meta.world = fileName.split('__')[0];
        if (!meta.createdAt) meta.createdAt = st.mtimeMs;
        writeSidecar(full, meta);
      } catch (e) { continue; }
    }
    out.push({ ...meta, file: fileName, path: full, zipSize: st.size });
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function resolveBackup(instanceId, fileName) {
  const name = assertName(fileName, '备份文件名');
  if (!/\.zip$/i.test(name)) throw new Error('备份文件名无效');
  const dir = backupDir(instanceId);
  const full = path.join(dir, name);
  if (!full.startsWith(path.normalize(dir) + path.sep) || !fs.existsSync(full)) {
    throw new Error('备份不存在');
  }
  return full;
}

function removeBackup(instanceId, fileName) {
  const full = resolveBackup(instanceId, fileName);
  fs.unlinkSync(full);
  try { fs.unlinkSync(sidecarPath(full)); } catch (e) { /* 没有附带信息就算了 */ }
  return true;
}

/** 只保留某个世界最新的 keep 份自动备份（手动备份与恢复前备份不受影响） */
function pruneBackups(instanceId, worldName, keep = 5) {
  const limit = Math.max(1, Number(keep) || 5);
  const auto = listBackups(instanceId)
    .filter((b) => b.world === worldName && b.kind === 'auto')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const removed = [];
  for (const b of auto.slice(limit)) {
    try { removeBackup(instanceId, b.file); removed.push(b.file); } catch (e) { /* 单个删除失败不阻断 */ }
  }
  return removed;
}

/** 启动前自动备份所有世界 */
function backupAllWorlds(instanceId, opts = {}) {
  const { keep = 5, onProgress = () => {}, meta = {} } = opts;
  const worlds = listWorlds(instanceId).filter((w) => w.hasLevelDat);
  const created = [];
  const failed = [];
  worlds.forEach((w, idx) => {
    try {
      onProgress({
        stage: 'backup',
        done: idx,
        total: worlds.length,
        text: `启动前备份（${idx + 1}/${worlds.length}）`,
      });
      created.push(createBackup(instanceId, w.name, { kind: 'auto', note: '启动前自动备份', meta }));
      pruneBackups(instanceId, w.name, keep);
    } catch (e) {
      failed.push({ world: w.name, error: e.message });
    }
  });
  if (worlds.length) {
    onProgress({ stage: 'backup', done: worlds.length, total: worlds.length, text: '启动前备份完成' });
  }
  return { created, failed, worlds: worlds.length };
}

/**
 * 恢复备份到 saves/<世界>。
 * 会先给当前世界做一份「恢复前」备份，失败则中止恢复。
 */
function restoreBackup(instanceId, fileName, opts = {}) {
  const { onProgress = () => {}, meta = {} } = opts;
  const full = resolveBackup(instanceId, fileName);
  const zip = new AdmZip(full);
  const record = readMetaFromZip(zip) || {};
  const worldName = assertName(opts.worldName || record.world || fileName.split('__')[0], '世界名称');
  const target = path.join(savesDir(instanceId), worldName);

  let preBackup = null;
  if (fs.existsSync(target)) {
    onProgress({ stage: 'restore', done: 0, total: 3, text: '正在备份当前世界' });
    preBackup = createBackup(instanceId, worldName, {
      kind: 'pre-restore',
      note: '恢复前自动备份',
      meta,
      onProgress: () => {},
    });
  }

  onProgress({ stage: 'restore', done: 1, total: 3, text: '正在清空当前世界' });
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });

  onProgress({ stage: 'restore', done: 2, total: 3, text: '正在解压备份' });
  let count = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    if (name === META_ENTRY) continue;
    const dest = safeJoin(target, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
    count++;
  }

  onProgress({ stage: 'restore', done: 3, total: 3, text: '恢复完成' });
  return { world: worldName, files: count, preBackup };
}

/**
 * 把外部 zip 导入为备份。
 * 允许两种结构：根目录即世界内容，或根目录下只有一个世界文件夹。
 */
function importBackupFile(instanceId, srcFile, opts = {}) {
  const { meta = {} } = opts;
  if (!fs.existsSync(srcFile)) throw new Error('备份文件不存在');
  const src = new AdmZip(srcFile);
  const entries = src.getEntries().filter((e) => !e.isDirectory);

  const hasRootLevel = entries.some((e) => e.entryName.replace(/\\/g, '/') === 'level.dat');
  let worldName = null;
  let prefix = '';
  if (!hasRootLevel) {
    const tops = new Set(entries.map((e) => e.entryName.replace(/\\/g, '/').split('/')[0]));
    if (tops.size !== 1) throw new Error('备份包结构不正确：根目录应包含 level.dat，或只包含一个世界文件夹');
    prefix = `${[...tops][0]}/`;
    if (!entries.some((e) => e.entryName.replace(/\\/g, '/') === `${prefix}level.dat`)) {
      throw new Error('备份包结构不正确：找不到 level.dat');
    }
    worldName = [...tops][0];
  }

  const record = readMetaFromZip(src) || {};
  if (!worldName) worldName = record.world || path.basename(srcFile, path.extname(srcFile));
  worldName = assertName(worldName, '世界名称');

  const dir = backupDir(instanceId);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `${fileSafe(worldName)}__${stamp()}.zip`;
  const dest = path.join(dir, fileName);

  if (!prefix) {
    fs.copyFileSync(srcFile, dest);
  } else {
    // 剥掉外层文件夹，重新打包成统一结构
    const out = new AdmZip();
    for (const entry of entries) {
      const name = entry.entryName.replace(/\\/g, '/');
      if (name === META_ENTRY) continue;
      if (!name.startsWith(prefix)) continue;
      out.addFile(name.slice(prefix.length), entry.getData());
    }
    out.writeZip(dest);
  }

  const st = fs.statSync(dest);
  const full = {
    world: worldName,
    instanceId,
    instanceName: meta.instanceName || record.instanceName || '',
    mcVersion: meta.mcVersion || record.mcVersion || '',
    loader: meta.loader || record.loader || '',
    kind: 'manual',
    note: record.note ? `${record.note}（导入）` : '从外部文件导入',
    createdAt: record.createdAt || st.mtimeMs,
    size: record.size || st.size,
    files: record.files || 0,
    file: fileName,
    path: dest,
    zipSize: st.size,
  };
  writeSidecar(dest, full);
  return full;
}

function exportBackup(instanceId, fileName, destFile) {
  const full = resolveBackup(instanceId, fileName);
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  fs.copyFileSync(full, destFile);
  return { file: destFile, size: fs.statSync(destFile).size };
}

/** 删除实例时一并清掉备份 */
function removeInstanceBackups(instanceId) {
  try { fs.rmSync(backupDir(instanceId), { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
  return true;
}

/* ---------------- 截图 ---------------- */

function screenshotPath(instanceId, name) {
  const safe = assertName(name, '截图文件名');
  const dir = screenshotsDir(instanceId);
  const full = path.join(dir, safe);
  if (!full.startsWith(path.normalize(dir) + path.sep)) throw new Error('非法路径');
  return full;
}

function listScreenshots(instanceId) {
  const dir = screenshotsDir(instanceId);
  if (!fs.existsSync(dir)) return { dir, items: [] };
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!IMAGE_EXT.has(path.extname(name).toLowerCase())) continue;
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isFile()) continue;
    items.push({
      name,
      size: st.size,
      mtime: st.mtimeMs,
      url: `pcimg://local/${encodeURIComponent(instanceId)}/${encodeURIComponent(name)}`,
    });
  }
  return { dir, items: items.sort((a, b) => b.mtime - a.mtime) };
}

function removeScreenshot(instanceId, name) {
  const full = screenshotPath(instanceId, name);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  return true;
}

module.exports = {
  META_ENTRY,
  savesDir,
  screenshotsDir,
  backupDir,
  listWorlds,
  createBackup,
  listBackups,
  removeBackup,
  pruneBackups,
  backupAllWorlds,
  restoreBackup,
  importBackupFile,
  exportBackup,
  removeInstanceBackups,
  listScreenshots,
  removeScreenshot,
  screenshotPath,
  dirStats,
};
