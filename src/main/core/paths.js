'use strict';
/**
 * 路径管理：游戏数据目录可由用户指定（默认尽量不放 C 盘），支持整体迁移。
 *
 * 数据根（appRoot）下：
 *   game/versions、game/libraries、game/assets、game/instances、game/backups、game/runtime
 *   cache、terracotta、easytier
 * 配置文件与日志仍在用户数据目录（%APPDATA%/PixelCraft），不随数据根迁移。
 *
 * 实例目录的解析规则（resolveInstanceDir）：
 *   1. 实例指定了自定义目录（customDir，绝对路径）→ 直接使用
 *   2. 否则在实例所属的游戏目录（gameDirId）下：
 *      - 版本隔离开启 → <游戏目录>/<实例ID>   每个实例独立的存档、模组、配置
 *      - 版本隔离关闭 → <游戏目录>/shared      多个实例共用同一套存档、模组、配置
 */
const path = require('path');
const fs = require('fs');

let rootOverride = null;
let resolvedBase = null;

/** 懒加载配置，避免 paths 与 config 互相 require 时循环依赖 */
function cfg() {
  return require('./config');
}

/** Electron 用户数据目录（配置、账号、日志所在位置） */
function userDataDir() {
  const { app } = require('electron');
  return app.getPath('userData');
}

/** 设置里指定的数据目录（必须是绝对路径） */
function configuredRoot() {
  try {
    const s = cfg().getSettings();
    const v = s && typeof s.dataRoot === 'string' ? s.dataRoot.trim() : '';
    return v && path.isAbsolute(v) ? path.normalize(v) : '';
  } catch (e) {
    return '';
  }
}

/** 旧版本默认位置：用户数据目录本身 */
function legacyBase() {
  return userDataDir();
}

/** 该位置是否已经放过游戏数据（升级用户不能被悄悄换目录） */
function hasGameData(base) {
  for (const sub of ['game/versions', 'game/libraries', 'game/assets', 'game/instances', 'game/runtime', 'cache']) {
    try {
      if (fs.existsSync(path.join(base, sub))) return true;
    } catch (e) { /* ignore */ }
  }
  return false;
}

/** 建议位置：Windows 下在可写的非 C 盘里挑剩余空间最大的一个 */
function suggestBase() {
  if (process.platform === 'win32') {
    let best = null;
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`;
      try {
        fs.accessSync(drive, fs.constants.W_OK);
        let free = 0;
        if (typeof fs.statfsSync === 'function') {
          const st = fs.statfsSync(drive);
          free = Number(st.bavail) * Number(st.bsize);
        }
        if (!best || free > best.free) best = { drive, free };
      } catch (e) { /* 盘不存在或不可写 */ }
    }
    if (best) return path.join(best.drive, 'PixelCraft mc');
  }
  return legacyBase();
}

/** 目录是否可用（能创建、能写）；不可用时回退到用户数据目录，避免启动即崩 */
function usable(base) {
  try {
    fs.mkdirSync(base, { recursive: true });
    fs.accessSync(base, fs.constants.W_OK);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 当前数据根：
 * 1. 测试/命令行覆盖（setRoot）
 * 2. 设置里指定的目录（不可用则回退）
 * 3. 旧位置已有数据 → 继续用旧位置
 * 4. 全新安装 → 建议位置（尽量不在 C 盘）
 */
function appRoot() {
  if (rootOverride) return rootOverride;
  if (resolvedBase) return resolvedBase;
  const legacy = legacyBase();
  const configured = configuredRoot();
  if (configured) {
    resolvedBase = usable(configured) ? configured : legacy;
    return resolvedBase;
  }
  if (hasGameData(legacy)) {
    resolvedBase = legacy;
    return resolvedBase;
  }
  const suggested = suggestBase();
  resolvedBase = usable(suggested) ? suggested : legacy;
  return resolvedBase;
}

function setRoot(dir) {
  rootOverride = dir;
}

/** 根目录变化后调用：丢弃缓存，重新按设置解析 */
function reloadRoot() {
  resolvedBase = null;
}

const P = {
  get root() { return path.join(appRoot(), 'game'); },
  get versions() { return path.join(P.root, 'versions'); },
  get assets() { return path.join(P.root, 'assets'); },
  get libraries() { return path.join(P.root, 'libraries'); },
  get instances() { return path.join(P.root, 'instances'); },
  get backups() { return path.join(P.root, 'backups'); },
  get runtime() { return path.join(P.root, 'runtime'); },
  get cache() { return path.join(appRoot(), 'cache'); },
  get terracotta() { return path.join(appRoot(), 'terracotta'); },
  get easytier() { return path.join(appRoot(), 'easytier'); },
  // 皮肤与日志体积小、跟着配置走，不随数据根迁移
  get skins() { return path.join(userDataDir(), 'skins'); },
  get logs() { return path.join(userDataDir(), 'logs'); },
};

function ensureAll() {
  for (const k of Object.keys(P)) {
    try { fs.mkdirSync(P[k], { recursive: true }); } catch (e) { /* ignore */ }
  }
  return P;
}

/** 默认游戏目录的固定 ID */
const DEFAULT_GAME_DIR_ID = 'default';
/** 关闭版本隔离时实例共用的目录名 */
const SHARED_DIR_NAME = 'shared';

function defaultGameDir() {
  return { id: DEFAULT_GAME_DIR_ID, name: '默认游戏目录', path: P.instances };
}

/** 游戏目录列表（至少包含默认目录） */
function gameDirs() {
  const s = cfg().getSettings();
  const list = Array.isArray(s.gameDirs)
    ? s.gameDirs.filter((d) => d && typeof d.path === 'string' && d.path)
    : [];
  if (!list.length) return [defaultGameDir()];
  return list.map((d) => ({
    id: String(d.id || DEFAULT_GAME_DIR_ID),
    name: String(d.name || '游戏目录'),
    path: d.path,
  }));
}

function gameDirById(id) {
  const list = gameDirs();
  return list.find((d) => d.id === id) || list[0];
}

function activeGameDirId() {
  const s = cfg().getSettings();
  const list = gameDirs();
  return list.some((d) => d.id === s.activeGameDir) ? s.activeGameDir : list[0].id;
}

/** 实例是否使用独立目录（未显式指定时跟随全局设置） */
function isIsolated(inst) {
  if (inst && typeof inst.isolated === 'boolean') return inst.isolated;
  return cfg().getSettings().versionIsolation !== false;
}

/** 解析实例的游戏目录 */
function resolveInstanceDir(inst) {
  if (inst.customDir && path.isAbsolute(inst.customDir)) return path.normalize(inst.customDir);
  const base = gameDirById(inst.gameDirId).path;
  return path.join(base, isIsolated(inst) ? inst.id : SHARED_DIR_NAME);
}

/** 实例目录类型：custom 自定义 / isolated 独立 / shared 共用 */
function instanceDirMode(inst) {
  if (inst.customDir && path.isAbsolute(inst.customDir)) return 'custom';
  return isIsolated(inst) ? 'isolated' : 'shared';
}

function instanceDir(id) {
  const inst = cfg().getInstance(id) || { id, gameDirId: activeGameDirId() };
  return resolveInstanceDir(inst);
}

function ensureInstanceDir(inst) {
  const d = resolveInstanceDir(inst);
  for (const sub of ['', 'mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'datapacks', 'skins']) {
    fs.mkdirSync(path.join(d, sub), { recursive: true });
  }
  return d;
}

function ensureInstance(id) {
  const inst = cfg().getInstance(id) || { id, gameDirId: activeGameDirId() };
  return ensureInstanceDir(inst);
}

module.exports = {
  P,
  ensureAll,
  setRoot,
  reloadRoot,
  appRoot,
  userDataDir,
  configuredRoot,
  suggestBase,
  hasGameData,
  DEFAULT_GAME_DIR_ID,
  SHARED_DIR_NAME,
  defaultGameDir,
  gameDirs,
  gameDirById,
  activeGameDirId,
  isIsolated,
  instanceDirMode,
  resolveInstanceDir,
  instanceDir,
  ensureInstanceDir,
  ensureInstance,
};
