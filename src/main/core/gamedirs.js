'use strict';
/**
 * 游戏目录管理：
 * - 多个游戏目录：添加 / 改名 / 更改位置（可迁移数据）/ 删除 / 切换当前
 * - 实例目录：所属游戏目录、自定义目录、版本隔离的变更，必要时把旧目录内容搬过去
 * 版本、资源与依赖库始终放在默认位置，这里只管实例存放位置。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const paths = require('./paths');

const { DEFAULT_GAME_DIR_ID } = paths;

function newDirId() {
  return `gd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizePath(p, label = '目录路径') {
  const v = String(p || '').trim();
  if (!v) throw new Error(`请填写${label}`);
  if (!path.isAbsolute(v)) throw new Error(`${label}必须是绝对路径`);
  return path.normalize(v);
}

function samePath(a, b) {
  const na = path.normalize(a);
  const nb = path.normalize(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** 目录存在且可写，不可用时抛错 */
function ensureWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (e) {
    throw new Error(`无法使用目录 ${dir}：${e.message}`);
  }
  return dir;
}

/** 新旧目录是否存在嵌套关系（嵌套时不能直接搬） */
function nested(a, b) {
  const na = path.normalize(a);
  const nb = path.normalize(b);
  return na.startsWith(nb + path.sep) || nb.startsWith(na + path.sep);
}

function instancesOf(dirId) {
  return config.getInstances().filter((i) => (i.gameDirId || DEFAULT_GAME_DIR_ID) === dirId);
}

/** 把 from 里的内容搬到 to：同名文件覆盖，目录合并；搬空后顺手删掉空的源目录 */
function moveContents(from, to) {
  if (!fs.existsSync(from)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let moved = 0;
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    const dest = path.join(to, name);
    if (!fs.existsSync(dest)) {
      try {
        fs.renameSync(src, dest);
        moved++;
        continue;
      } catch (e) { /* 跨盘或被占用时退回复制 */ }
    }
    fs.cpSync(src, dest, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
    moved++;
  }
  try { fs.rmdirSync(from); } catch (e) { /* 还有残留内容时保留目录 */ }
  return moved;
}

function describeDir(d) {
  const instances = instancesOf(d.id);
  let exists = false;
  let writable = false;
  try {
    exists = fs.existsSync(d.path);
    if (exists) {
      fs.accessSync(d.path, fs.constants.W_OK);
      writable = true;
    }
  } catch (e) { writable = false; }
  return {
    id: d.id,
    name: d.name,
    path: d.path,
    exists,
    writable,
    instanceCount: instances.length,
    sharedCount: instances.filter((i) => paths.instanceDirMode(i) === 'shared').length,
    customCount: instances.filter((i) => paths.instanceDirMode(i) === 'custom').length,
  };
}

function list() {
  const s = config.getSettings();
  const activeId = paths.activeGameDirId();
  const dirs = paths.gameDirs().map((d) => ({ ...describeDir(d), active: d.id === activeId }));
  return { dirs, activeId, isolation: s.versionIsolation !== false };
}

function add({ name, path: p } = {}) {
  const dir = ensureWritable(normalizePath(p));
  const dirs = paths.gameDirs();
  if (dirs.some((d) => samePath(d.path, dir))) throw new Error('该目录已在列表中');
  const entry = {
    id: newDirId(),
    name: String(name || '').trim() || path.basename(dir) || '游戏目录',
    path: dir,
  };
  config.updateSettings({ gameDirs: [...dirs, entry] });
  return { ...list(), added: entry };
}

/**
 * 改名或更改目录位置。
 * 位置变化时 migrate 为真会把旧目录里的实例文件搬到新位置。
 */
function update({ id, name, path: p, migrate = true } = {}) {
  const dirs = paths.gameDirs();
  const idx = dirs.findIndex((d) => d.id === id);
  if (idx < 0) throw new Error('游戏目录不存在');
  const cur = dirs[idx];
  const next = { ...cur };
  if (name !== undefined) next.name = String(name).trim() || cur.name;

  let moved = 0;
  if (p !== undefined) {
    const target = normalizePath(p);
    if (!samePath(target, cur.path)) {
      if (dirs.some((d) => d.id !== id && samePath(d.path, target))) throw new Error('该目录已在列表中');
      if (nested(target, cur.path)) throw new Error('新位置不能位于原目录内部，也不能包含原目录');
      ensureWritable(target);
      if (migrate && fs.existsSync(cur.path)) moved = moveContents(cur.path, target);
      next.path = target;
    }
  }

  const updated = dirs.slice();
  updated[idx] = next;
  config.updateSettings({ gameDirs: updated });
  return { ...list(), moved };
}

function remove({ id, deleteFiles = false } = {}) {
  const dirs = paths.gameDirs();
  if (dirs.length <= 1) throw new Error('至少需要保留一个游戏目录');
  const cur = dirs.find((d) => d.id === id);
  if (!cur) throw new Error('游戏目录不存在');
  if (instancesOf(id).length) throw new Error('该目录下还有实例，请先删除或移走这些实例');

  const next = dirs.filter((d) => d.id !== id);
  const patch = { gameDirs: next };
  if (paths.activeGameDirId() === id) patch.activeGameDir = next[0].id;
  config.updateSettings(patch);

  if (deleteFiles) {
    try { fs.rmSync(cur.path, { recursive: true, force: true }); } catch (e) { /* 删不掉不影响记录移除 */ }
  }
  return list();
}

function activate(id) {
  const dirs = paths.gameDirs();
  if (!dirs.some((d) => d.id === id)) throw new Error('游戏目录不存在');
  config.updateSettings({ activeGameDir: id });

  // 选中实例跟随当前目录
  const insts = instancesOf(id);
  const sel = config.getSelectedInstance();
  if (!sel || (sel.gameDirId || DEFAULT_GAME_DIR_ID) !== id) {
    config.setSelectedInstance(insts.length ? insts[0].id : null);
  }
  return list();
}

function get(id) {
  const d = paths.gameDirs().find((x) => x.id === id);
  if (!d) throw new Error('游戏目录不存在');
  return d;
}

/** 当前游戏目录下的实例 */
function activeInstances() {
  return instancesOf(paths.activeGameDirId());
}

function selectedInstance() {
  const insts = activeInstances();
  const sel = config.getSelectedInstance();
  if (sel && insts.some((i) => i.id === sel.id)) return sel;
  return insts[0] || null;
}

/** 选中实例；若它不在当前目录，先切到它所在的目录 */
function selectInstance(id) {
  const inst = config.getInstance(id);
  if (!inst) throw new Error('实例不存在');
  const dirId = inst.gameDirId || DEFAULT_GAME_DIR_ID;
  if (dirId !== paths.activeGameDirId()) config.updateSettings({ activeGameDir: dirId });
  config.setSelectedInstance(id);
  return config.getInstance(id);
}

/** 实例目录信息（给界面展示用） */
function dirInfo(inst) {
  const mode = paths.instanceDirMode(inst);
  const gd = paths.gameDirById(inst.gameDirId);
  return {
    path: paths.resolveInstanceDir(inst),
    mode,
    gameDirId: gd.id,
    gameDirName: gd.name,
    gameDirPath: gd.path,
  };
}

function withDirInfo(list2) {
  return list2.map((i) => ({ ...i, dirInfo: dirInfo(i) }));
}

/** 新建实例时校验并补齐目录字段 */
function normalizeNewInstance(payload = {}) {
  const out = { customDir: null, isolated: null };
  if (payload.gameDirId) {
    if (!paths.gameDirs().some((d) => d.id === payload.gameDirId)) throw new Error('游戏目录不存在');
    out.gameDirId = payload.gameDirId;
  } else {
    out.gameDirId = paths.activeGameDirId();
  }
  if (payload.customDir) out.customDir = ensureWritable(normalizePath(payload.customDir, '自定义目录'));
  if (typeof payload.isolated === 'boolean') out.isolated = payload.isolated;
  return out;
}

/**
 * 变更实例的目录归属 / 隔离 / 自定义目录。
 * 目录确实变化时，opts.moveFiles 为真会把旧目录内容搬到新目录；
 * 涉及共用目录（shared）时不搬，避免把其他实例的数据带走。
 */
function updateInstanceDir(id, patch = {}, opts = {}) {
  const inst = config.getInstance(id);
  if (!inst) throw new Error('实例不存在');

  const before = paths.resolveInstanceDir(inst);
  const beforeMode = paths.instanceDirMode(inst);
  const next = { ...inst };

  if (patch.gameDirId !== undefined) {
    if (!paths.gameDirs().some((d) => d.id === patch.gameDirId)) throw new Error('游戏目录不存在');
    next.gameDirId = patch.gameDirId;
  }
  if (patch.customDir !== undefined) {
    next.customDir = patch.customDir ? ensureWritable(normalizePath(patch.customDir, '自定义目录')) : null;
  }
  if (patch.isolated !== undefined) {
    next.isolated = typeof patch.isolated === 'boolean' ? patch.isolated : null;
  }

  const after = paths.resolveInstanceDir(next);
  const afterMode = paths.instanceDirMode(next);
  const sharedInvolved = beforeMode === 'shared' || afterMode === 'shared';

  let moved = 0;
  let moveError = null;
  if (before !== after) {
    if (opts.moveFiles && !sharedInvolved && fs.existsSync(before)) {
      try {
        if (nested(before, after)) throw new Error('新旧目录存在嵌套关系，未迁移文件');
        moved = moveContents(before, after);
      } catch (e) {
        moveError = e.message;
      }
    }
    paths.ensureInstanceDir(next);
  }

  config.updateInstance(id, {
    gameDirId: next.gameDirId || DEFAULT_GAME_DIR_ID,
    customDir: next.customDir || null,
    isolated: typeof next.isolated === 'boolean' ? next.isolated : null,
  });

  const saved = config.getInstance(id);
  return {
    instance: saved,
    from: before,
    to: after,
    moved,
    moveError,
    sharedInvolved,
    dirInfo: dirInfo(saved),
  };
}

module.exports = {
  list,
  add,
  update,
  remove,
  activate,
  get,
  activeInstances,
  selectedInstance,
  selectInstance,
  dirInfo,
  withDirInfo,
  normalizeNewInstance,
  updateInstanceDir,
  moveContents,
};
