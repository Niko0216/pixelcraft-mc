'use strict';
/**
 * 配置与数据持久化：设置、实例、账号。
 * 敏感令牌使用 Electron safeStorage 加密后落盘。
 */
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');
const paths = require('./paths');
const { P } = paths;

const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
const ACCOUNTS_FILE = () => path.join(app.getPath('userData'), 'accounts.json');

const DEFAULT_SETTINGS = {
  /** auto 自动选最快源 / official 官方 / bmclapi 国内镜像 */
  mirror: 'auto',
  /** 当前源失败时是否自动换另一个源 */
  autoMirrorFallback: true,
  /** HTTP(S) 代理，例如 http://127.0.0.1:7890；留空则跟随系统环境变量 */
  proxy: '',
  concurrency: 12,
  /** 单个主机同时下载数上限（防止 Modrinth 等源限流） */
  hostConcurrency: 8,
  /** CurseForge API Key（https://console.curseforge.com 申请），留空则 CurseForge 源不可用 */
  curseforgeKey: '',
  /** 游戏数据目录（versions / libraries / assets / instances / 缓存等），留空则自动选择（尽量不在 C 盘） */
  dataRoot: '',
  javaPath: '',
  autoDownloadJava: true,
  /** Java 选择模式：auto 自动匹配 / custom 强制使用 javaPath */
  javaMode: 'auto',
  theme: {
    color: '#4c8dff',
    mode: 'dark',
  },
  maxMemory: 4096,
  minMemory: 1024,
  jvmArgs: '',
  gameArgs: '',
  closeAfterLaunch: false,
  keepLauncherOpen: true,
  /** 启动游戏前自动备份所有世界 */
  autoBackupBeforeLaunch: false,
  /** 每个世界保留的自动备份份数 */
  backupKeep: 5,
  /** 游戏目录列表：实例按目录分组存放，版本/资源/库仍在默认位置 */
  gameDirs: [],
  /** 当前使用的游戏目录 ID */
  activeGameDir: 'default',
  /** 新建实例默认是否版本隔离（每个实例独立目录） */
  versionIsolation: true,
  windowWidth: 1280,
  windowHeight: 800,
  msClientId: '',
  skinSite: 'https://littleskin.cn/api/yggdrasil',
  showSnapshots: false,
  showOldVersions: false,
  terracottaNodes: [],
  easytier: {
    networkName: '',
    networkSecret: '',
    peers: 'tcp://public.easytier.top:11010',
    virtualIp: '',
  },
};

let cache = null;

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (e) {
    console.error('读取配置失败', file, e.message);
  }
  return fallback;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function load() {
  if (cache) return cache;
  const raw = readJson(CONFIG_FILE(), {});
  cache = {
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    instances: Array.isArray(raw.instances) ? raw.instances : [],
    selectedInstance: raw.selectedInstance || null,
    servers: Array.isArray(raw.servers) ? raw.servers : [],
  };
  // 补齐嵌套默认值
  cache.settings.easytier = { ...DEFAULT_SETTINGS.easytier, ...(cache.settings.easytier || {}) };
  normalizeSettings(cache.settings);
  cache.instances = normalizeInstances(cache.instances, cache.settings.gameDirs);
  return cache;
}

/** 游戏目录列表与隔离开关的规范化（旧配置自动补默认目录） */
function normalizeSettings(s) {
  const dirs = Array.isArray(s.gameDirs)
    ? s.gameDirs
      .filter((d) => d && typeof d.path === 'string' && d.path)
      .map((d) => ({
        id: String(d.id || paths.DEFAULT_GAME_DIR_ID),
        name: String(d.name || '游戏目录'),
        path: d.path,
      }))
    : [];
  s.gameDirs = dirs.length ? dirs : [paths.defaultGameDir()];
  if (!s.gameDirs.some((d) => d.id === s.activeGameDir)) s.activeGameDir = s.gameDirs[0].id;
  if (typeof s.versionIsolation !== 'boolean') s.versionIsolation = true;
  if (!['auto', 'official', 'bmclapi'].includes(s.mirror)) s.mirror = 'auto';
  const host = Number(s.hostConcurrency);
  s.hostConcurrency = host > 0 ? Math.min(64, Math.floor(host)) : 8;
  s.dataRoot = typeof s.dataRoot === 'string' ? s.dataRoot.trim() : '';
  return s;
}

/** 实例补齐目录字段：老实例归入默认游戏目录，隔离项未设置时跟随全局 */
function normalizeInstances(list, dirs) {
  const ids = new Set(dirs.map((d) => d.id));
  const fallback = ids.has(paths.DEFAULT_GAME_DIR_ID) ? paths.DEFAULT_GAME_DIR_ID : dirs[0].id;
  return list.map((i) => ({
    ...i,
    gameDirId: ids.has(i.gameDirId) ? i.gameDirId : fallback,
    customDir: typeof i.customDir === 'string' && i.customDir ? i.customDir : null,
    isolated: typeof i.isolated === 'boolean' ? i.isolated : null,
  }));
}

function save() {
  if (!cache) return;
  writeJson(CONFIG_FILE(), cache);
}

function getSettings() {
  return { ...load().settings };
}

function updateSettings(patch) {
  const c = load();
  c.settings = { ...c.settings, ...patch };
  if (patch && patch.easytier) {
    c.settings.easytier = { ...c.settings.easytier, ...patch.easytier };
  }
  normalizeSettings(c.settings);
  save();
  return { ...c.settings };
}

function getInstances() {
  return load().instances.map((i) => ({ ...i }));
}

function getInstance(id) {
  return load().instances.find((i) => i.id === id) || null;
}

function addInstance(inst) {
  const c = load();
  const [normalized] = normalizeInstances([inst], c.settings.gameDirs);
  c.instances.push(normalized);
  if (!c.selectedInstance) c.selectedInstance = normalized.id;
  save();
  return normalized;
}

function updateInstance(id, patch) {
  const c = load();
  const idx = c.instances.findIndex((i) => i.id === id);
  if (idx < 0) return null;
  c.instances[idx] = { ...c.instances[idx], ...patch };
  save();
  return c.instances[idx];
}

function removeInstance(id) {
  const c = load();
  c.instances = c.instances.filter((i) => i.id !== id);
  if (c.selectedInstance === id) c.selectedInstance = c.instances[0] ? c.instances[0].id : null;
  save();
}

function getSelectedInstance() {
  const c = load();
  return c.instances.find((i) => i.id === c.selectedInstance) || null;
}

function setSelectedInstance(id) {
  const c = load();
  c.selectedInstance = id;
  save();
}

function getServers() {
  return load().servers.map((s) => ({ ...s }));
}

function setServers(list) {
  const c = load();
  c.servers = list;
  save();
  return list;
}

/* ---------------- 账号 ---------------- */

function encryptSecret(plain) {
  if (!plain) return null;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { __enc: safeStorage.encryptString(plain).toString('base64') };
    }
  } catch (e) { /* fallthrough */ }
  return { __plain: plain };
}

function decryptSecret(obj) {
  if (!obj) return null;
  try {
    if (obj.__enc) {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(obj.__enc, 'base64'));
      }
      return null;
    }
    if (obj.__plain) return obj.__plain;
  } catch (e) {
    console.error('解密失败', e.message);
  }
  return null;
}

function loadAccountsRaw() {
  const data = readJson(ACCOUNTS_FILE(), { accounts: [], selected: null });
  if (!Array.isArray(data.accounts)) data.accounts = [];
  return data;
}

function getAccounts() {
  const data = loadAccountsRaw();
  return data.accounts.map((a) => {
    const copy = { ...a };
    delete copy.secrets;
    return copy;
  });
}

function getSelectedAccountId() {
  return loadAccountsRaw().selected;
}

function setSelectedAccount(id) {
  const data = loadAccountsRaw();
  data.selected = id;
  writeJson(ACCOUNTS_FILE(), data);
}

/** 读取账号的明文令牌（仅主进程使用） */
function getAccountSecrets(id) {
  const data = loadAccountsRaw();
  const acc = data.accounts.find((a) => a.id === id);
  if (!acc || !acc.secrets) return {};
  const out = {};
  for (const [k, v] of Object.entries(acc.secrets)) {
    out[k] = decryptSecret(v);
  }
  return out;
}

function upsertAccount(account, secrets = {}) {
  const data = loadAccountsRaw();
  const idx = data.accounts.findIndex((a) => a.id === account.id);
  const enc = {};
  for (const [k, v] of Object.entries(secrets)) {
    if (v !== undefined && v !== null && v !== '') enc[k] = encryptSecret(String(v));
  }
  const record = { ...account, secrets: enc };
  if (idx >= 0) data.accounts[idx] = { ...data.accounts[idx], ...record };
  else data.accounts.push(record);
  if (!data.selected) data.selected = account.id;
  writeJson(ACCOUNTS_FILE(), data);
  return account;
}

function removeAccount(id) {
  const data = loadAccountsRaw();
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.selected === id) data.selected = data.accounts[0] ? data.accounts[0].id : null;
  writeJson(ACCOUNTS_FILE(), data);
}

module.exports = {
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings,
  getInstances,
  getInstance,
  addInstance,
  updateInstance,
  removeInstance,
  getSelectedInstance,
  setSelectedInstance,
  getServers,
  setServers,
  getAccounts,
  getSelectedAccountId,
  setSelectedAccount,
  getAccountSecrets,
  upsertAccount,
  removeAccount,
  P,
};
