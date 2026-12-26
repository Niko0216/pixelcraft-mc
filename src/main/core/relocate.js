'use strict';
/**
 * 游戏数据目录迁移：把 versions / libraries / assets / instances / 缓存 / 联机组件
 * 整体搬到用户指定的位置（默认尽量避开 C 盘），并修正指向旧位置的路径。
 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const config = require('./config');

/** 迁移时需要搬走的顶层目录（都挂在数据根下） */
const MOVABLE = ['game', 'cache', 'terracotta', 'easytier'];

function norm(p) {
  const n = path.normalize(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

/** child 是否位于 parent 内部（含相等） */
function isInside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/** 统计目录占用（字节），最多遍历 limit 个条目，避免超大目录卡住 */
async function dirSize(dir, limit = 300000) {
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < limit) {
    const cur = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch (e) { continue; }
    for (const it of entries) {
      if (++seen > limit) break;
      const full = path.join(cur, it.name);
      if (it.isDirectory()) {
        stack.push(full);
      } else if (it.isFile()) {
        try { total += (await fs.promises.stat(full)).size; } catch (e) { /* ignore */ }
      }
    }
  }
  return total;
}

/** 当前数据目录信息（给设置页展示） */
async function rootInfo() {
  const root = paths.appRoot();
  let size = 0;
  try { size = await dirSize(root); } catch (e) { /* ignore */ }
  return {
    root,
    gameDir: paths.P.root,
    userData: paths.userDataDir(),
    configured: !!paths.configuredRoot(),
    onSystemDrive: process.platform === 'win32' && /^[cC]:/.test(root),
    suggested: paths.suggestBase(),
    size,
  };
}

/** 把指向旧目录的游戏目录与实例自定义目录改到新位置 */
function relocatePointers(from, to) {
  const s = config.getSettings();
  const dirs = Array.isArray(s.gameDirs) ? s.gameDirs : [];
  let changed = false;
  const next = dirs.map((d) => {
    if (d && typeof d.path === 'string' && isInside(d.path, from) && norm(d.path) !== norm(to)) {
      changed = true;
      return { ...d, path: path.join(to, path.relative(from, d.path)) };
    }
    return d;
  });
  if (changed) config.updateSettings({ gameDirs: next });

  for (const inst of config.getInstances()) {
    if (inst && inst.customDir && isInside(inst.customDir, from)) {
      config.updateInstance(inst.id, { customDir: path.join(to, path.relative(from, inst.customDir)) });
    }
  }
}

/**
 * 把数据根迁到 target。
 * opts: { onProgress, signal, removeSource }
 * 步骤：校验 → 复制 → 切换设置与路径 → 修正引用 → 删除旧数据。
 */
async function migrateRoot(target, opts = {}) {
  const { onProgress = () => {}, signal } = opts;
  const removeSource = opts.removeSource !== false;

  if (!target || typeof target !== 'string' || !path.isAbsolute(target)) {
    throw new Error('目标目录必须是绝对路径');
  }
  const from = paths.appRoot();
  const to = path.normalize(target);
  if (norm(to) === norm(from)) throw new Error('目标目录与当前目录相同');
  if (isInside(to, from)) throw new Error('目标目录不能位于当前数据目录内部');
  if (isInside(from, to)) throw new Error('当前数据目录不能位于目标目录内部');

  try {
    fs.mkdirSync(to, { recursive: true });
    const probe = path.join(to, `.pixelcraft-write-test-${Date.now()}`);
    fs.writeFileSync(probe, 'x');
    fs.unlinkSync(probe);
  } catch (e) {
    throw new Error(`目标目录不可写：${e.message}`);
  }

  const entries = MOVABLE.filter((name) => {
    try { return fs.existsSync(path.join(from, name)); } catch (e) { return false; }
  });

  for (let i = 0; i < entries.length; i++) {
    if (signal && signal.aborted) throw new Error('迁移已取消');
    const name = entries[i];
    onProgress({ stage: 'copy', done: i, total: entries.length, text: `迁移 ${name}` });
    await fs.promises.cp(path.join(from, name), path.join(to, name), {
      recursive: true,
      force: true,
      errorOnExist: false,
    });
  }
  onProgress({ stage: 'switch', done: entries.length, total: entries.length, text: '切换数据目录' });

  config.updateSettings({ dataRoot: to });
  paths.reloadRoot();
  paths.ensureAll();
  relocatePointers(from, to);

  if (removeSource) {
    for (const name of entries) {
      try { await fs.promises.rm(path.join(from, name), { recursive: true, force: true }); } catch (e) { /* 旧数据删不掉不影响使用 */ }
    }
  }

  onProgress({ stage: 'done', done: entries.length, total: entries.length, text: '迁移完成' });
  return { from, to, movedDirs: entries };
}

module.exports = {
  MOVABLE,
  isInside,
  dirSize,
  rootInfo,
  migrateRoot,
};
