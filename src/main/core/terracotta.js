'use strict';
/**
 * 陶瓦联机（Terracotta）：下载核心、启动、通过本机 HTTP 接口控制房间状态。
 *
 * 核心接口（来自 Terracotta 源码 src/server/states.rs）：
 *   GET /state                      -> { state, index, room?, url?, profiles?, difficulty?, type? }
 *   GET /state/ide                  -> 回到待机
 *   GET /state/scanning?room&player&public_nodes  -> 房主开始扫描局域网世界
 *   GET /state/guesting?room&player&public_nodes  -> 房客加入房间
 *   GET /meta                       -> 版本信息
 *   GET /log?fetch=true             -> 日志
 *   GET /panic?peaceful=true        -> 关闭核心
 * 启动方式：terracotta --hmcl <端口文件>，核心会把 {"port":N} 写入该文件。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const tar = require('tar');
const net = require('./net');
const config = require('./config');
const { P } = require('./paths');

const DEFAULT_VERSION = '0.4.2';
const DEFAULT_NODES = [
  'tcp://public.easytier.top:11010',
  'tcp://public2.easytier.cn:54321',
  'https://etnode.zkitefly.eu.org/node1',
  'https://etnode.zkitefly.eu.org/node2',
];

const STATE_TEXT = {
  waiting: '待机中',
  'host-scanning': '正在等待游戏开放局域网…',
  'host-starting': '正在建立房间…',
  'host-ok': '房间已就绪',
  'guest-connecting': '正在连接房间…',
  'guest-starting': '正在建立连接…',
  'guest-ok': '已加入房间',
  exception: '发生错误',
};

const EXCEPTION_TEXT = {
  0: '无法连接到房主',
  1: '房主连接被重置',
  2: '房客端 EasyTier 崩溃',
  3: '房主端 EasyTier 崩溃',
  4: '无法连接到 Minecraft 服务器',
  5: '联机协议响应无效',
};

const DIFFICULTY_TEXT = {
  UNKNOWN: '未知',
  EASIEST: '极易',
  SIMPLE: '简单',
  MEDIUM: '中等',
  TOUGH: '困难',
};

function platformAsset(version) {
  if (process.platform === 'win32') {
    return process.arch === 'arm64'
      ? `terracotta-${version}-windows-arm64-pkg.tar.gz`
      : `terracotta-${version}-windows-x86_64-pkg.tar.gz`;
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64'
      ? `terracotta-${version}-macos-arm64-pkg.tar.gz`
      : `terracotta-${version}-macos-x86_64-pkg.tar.gz`;
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  return `terracotta-${version}-linux-${arch}-pkg.tar.gz`;
}

function downloadUrls(version, asset) {
  const tag = `v${version}`;
  return [
    `https://github.com/burningtnt/Terracotta/releases/download/${tag}/${asset}`,
    `https://gitee.com/burningtnt/Terracotta/releases/download/${tag}/${asset}`,
    `https://cnb.cool/HMCL-Terracotta/Terracotta/-/releases/download/${tag}/${asset}`,
  ];
}

async function fetchLatestVersion() {
  // 1. GitHub API
  try {
    const data = await net.getJson('https://api.github.com/repos/burningtnt/Terracotta/releases/latest', {
      timeout: 15000,
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (data && data.tag_name) return String(data.tag_name).replace(/^v/, '');
  } catch (e) { /* 限流或网络问题 */ }
  // 2. 页面解析
  try {
    const html = (await net.requestBuffer('https://github.com/burningtnt/Terracotta/releases/latest', { timeout: 20000 })).toString('utf8');
    const m = html.match(/\/burningtnt\/Terracotta\/releases\/tag\/v?([0-9]+\.[0-9]+\.[0-9]+)/);
    if (m) return m[1];
  } catch (e) { /* ignore */ }
  return DEFAULT_VERSION;
}

function coreDir() {
  return path.join(P.terracotta, 'core');
}

function findCoreExecutable() {
  const dir = coreDir();
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir);
  const exe = names.find((n) => /^terracotta.*\.exe$/i.test(n)) || names.find((n) => /^terracotta/.test(n) && !/\.(dll|txt|md)$/i.test(n));
  return exe ? path.join(dir, exe) : null;
}

async function ensureCore(onProgress = () => {}, version = null) {
  const ver = version || (await fetchLatestVersion());
  const existing = findCoreExecutable();
  const marker = path.join(coreDir(), 'VERSION');
  if (existing && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === ver) {
    return { path: existing, version: ver };
  }

  const asset = platformAsset(ver);
  const archive = path.join(P.terracotta, asset);
  let ok = false;
  let lastErr;
  for (const url of downloadUrls(ver, asset)) {
    try {
      onProgress({ stage: 'download', done: 0, total: 1, text: '下载陶瓦联机核心' });
      await net.downloadFile(url, archive, {
        retries: 2,
        timeout: 120000,
        force: true,
        onProgress: (r, t) => onProgress({ stage: 'download', done: r, total: t, text: '下载陶瓦联机核心' }),
      });
      ok = true;
      break;
    } catch (e) { lastErr = e; }
  }
  if (!ok) throw new Error(`下载陶瓦核心失败: ${lastErr && lastErr.message}`);

  const dir = coreDir();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  await tar.x({ file: archive, cwd: dir });
  fs.writeFileSync(marker, ver, 'utf8');

  const exe = findCoreExecutable();
  if (!exe) throw new Error('核心解压完成但找不到可执行文件');
  try { fs.chmodSync(exe, 0o755); } catch (e) { /* ignore */ }
  return { path: exe, version: ver };
}

/* ---------------- 运行控制 ---------------- */

let proc = null;
let port = null;
let pollTimer = null;
let listeners = [];
let lastState = null;

function on(fn) {
  listeners.push(fn);
  return () => { listeners = listeners.filter((f) => f !== fn); };
}

function emit(event) {
  for (const fn of listeners) {
    try { fn(event); } catch (e) { /* ignore */ }
  }
}

function isRunning() {
  return !!proc && port !== null;
}

function getStatus() {
  return {
    running: isRunning(),
    port,
    state: lastState,
    stateText: lastState ? (STATE_TEXT[lastState.state] || lastState.state) : null,
  };
}

async function httpGet(pathname) {
  if (!port) throw new Error('联机核心尚未启动');
  const buf = await net.requestBuffer(`http://127.0.0.1:${port}${pathname}`, { timeout: 10000 });
  const text = buf.toString('utf8');
  try { return JSON.parse(text); } catch (e) { return text; }
}

async function start(onProgress = () => {}) {
  if (isRunning()) return getStatus();
  const core = await ensureCore(onProgress);
  const portFile = path.join(P.terracotta, `port-${Date.now()}.json`);
  try { if (fs.existsSync(portFile)) fs.unlinkSync(portFile); } catch (e) { /* ignore */ }

  const args = ['--hmcl', portFile];
  proc = spawn(core.path, args, {
    cwd: coreDir(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => emit({ type: 'log', text: d.toString('utf8') }));
  proc.stderr.on('data', (d) => emit({ type: 'log', text: d.toString('utf8') }));
  proc.on('error', (e) => {
    emit({ type: 'error', text: `核心启动失败: ${e.message}` });
    proc = null;
    port = null;
  });
  proc.on('close', (code) => {
    emit({ type: 'exit', text: `联机核心已退出 (code=${code})`, code });
    proc = null;
    port = null;
    lastState = null;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  });

  // 等待端口文件
  const deadline = Date.now() + 30000;
  let found = null;
  while (Date.now() < deadline) {
    if (!proc) throw new Error('联机核心启动失败');
    if (fs.existsSync(portFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(portFile, 'utf8'));
        if (data && data.port) { found = data.port; break; }
      } catch (e) { /* 还没写完 */ }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!found) {
    stop();
    throw new Error('等待联机核心端口超时');
  }
  port = found;
  try { fs.unlinkSync(portFile); } catch (e) { /* ignore */ }

  // 轮询状态
  pollTimer = setInterval(async () => {
    try {
      const st = await httpGet('/state');
      lastState = st;
      emit({ type: 'state', state: st, text: STATE_TEXT[st.state] || st.state });
      if (st.state === 'exception') {
        emit({ type: 'exception', text: EXCEPTION_TEXT[st.type] || `错误 ${st.type}` });
      }
    } catch (e) { /* 忽略单次失败 */ }
  }, 1000);

  return getStatus();
}

async function stop() {
  if (port) {
    try { await net.requestBuffer(`http://127.0.0.1:${port}/panic?peaceful=true`, { timeout: 4000 }); } catch (e) { /* ignore */ }
  }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (proc) {
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  proc = null;
  port = null;
  lastState = null;
  return { running: false };
}

function nodesParam() {
  const s = config.getSettings();
  const custom = Array.isArray(s.terracottaNodes) ? s.terracottaNodes : [];
  const all = [...DEFAULT_NODES, ...custom.filter((n) => n && typeof n === 'string')];
  return all.map((n) => `public_nodes=${encodeURIComponent(n)}`).join('&');
}

async function hostRoom(opts = {}) {
  if (!isRunning()) await start(opts.onProgress || (() => {}));
  const params = [];
  if (opts.room) params.push(`room=${encodeURIComponent(opts.room)}`);
  if (opts.player) params.push(`player=${encodeURIComponent(opts.player)}`);
  const np = nodesParam();
  if (np) params.push(np);
  const q = params.length ? `?${params.join('&')}` : '';
  await httpGet(`/state/scanning${q}`);
  return true;
}

async function joinRoom(room, opts = {}) {
  if (!room || typeof room !== 'string') throw new Error('请输入房间码');
  if (!isRunning()) await start(opts.onProgress || (() => {}));
  const params = [`room=${encodeURIComponent(room.trim().toUpperCase())}`];
  if (opts.player) params.push(`player=${encodeURIComponent(opts.player)}`);
  const np = nodesParam();
  if (np) params.push(np);
  await httpGet(`/state/guesting?${params.join('&')}`);
  return true;
}

async function reset() {
  if (!isRunning()) return true;
  await httpGet('/state/ide');
  return true;
}

async function meta() {
  if (!isRunning()) return null;
  try { return await httpGet('/meta'); } catch (e) { return null; }
}

async function fetchLog() {
  if (!isRunning()) return '';
  try {
    const buf = await net.requestBuffer(`http://127.0.0.1:${port}/log?fetch=true`, { timeout: 10000 });
    return buf.toString('utf8');
  } catch (e) {
    return '';
  }
}

module.exports = {
  DEFAULT_NODES,
  STATE_TEXT,
  EXCEPTION_TEXT,
  DIFFICULTY_TEXT,
  ensureCore,
  fetchLatestVersion,
  start,
  stop,
  reset,
  hostRoom,
  joinRoom,
  meta,
  fetchLog,
  getStatus,
  isRunning,
  on,
};
