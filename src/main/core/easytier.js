'use strict';
/**
 * EasyTier 直连模式（高级）：把本机接入虚拟局域网，用于自建/公共节点组网联机。
 * 与陶瓦联机共用底层，但需要自行约定网络名与密钥。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const AdmZip = require('adm-zip');
const net = require('./net');
const config = require('./config');
const { P } = require('./paths');

const DEFAULT_VERSION = '2.7.2';

function assetName(version) {
  if (process.platform === 'win32') {
    if (process.arch === 'arm64') return `easytier-windows-arm64-v${version}.zip`;
    return `easytier-windows-x86_64-v${version}.zip`;
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? `easytier-macos-arm64-v${version}.zip` : `easytier-macos-x86_64-v${version}.zip`;
  }
  return process.arch === 'arm64' ? `easytier-linux-arm64-v${version}.zip` : `easytier-linux-x86_64-v${version}.zip`;
}

async function fetchLatestVersion() {
  try {
    const data = await net.getJson('https://api.github.com/repos/EasyTier/EasyTier/releases/latest', {
      timeout: 15000,
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (data && data.tag_name) return String(data.tag_name).replace(/^v/, '');
  } catch (e) { /* ignore */ }
  try {
    const html = (await net.requestBuffer('https://github.com/EasyTier/EasyTier/releases/latest', { timeout: 20000 })).toString('utf8');
    const m = html.match(/\/EasyTier\/EasyTier\/releases\/tag\/v?([0-9]+\.[0-9]+\.[0-9]+)/);
    if (m) return m[1];
  } catch (e) { /* ignore */ }
  return DEFAULT_VERSION;
}

function coreDir() {
  return path.join(P.easytier, 'core');
}

function findBins() {
  const dir = coreDir();
  if (!fs.existsSync(dir)) return { core: null, cli: null };
  const files = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d)) {
      const full = path.join(d, n);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dir);
  const isWin = process.platform === 'win32';
  const core = files.find((f) => /easytier-core(\.exe)?$/i.test(path.basename(f)));
  const cli = files.find((f) => /easytier-cli(\.exe)?$/i.test(path.basename(f)));
  return {
    core: core || null,
    cli: cli || null,
    isWin,
  };
}

async function ensureCore(onProgress = () => {}) {
  const version = await fetchLatestVersion();
  const marker = path.join(coreDir(), 'VERSION');
  const bins = findBins();
  if (bins.core && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === version) {
    return { ...bins, version };
  }

  const asset = assetName(version);
  const archive = path.join(P.easytier, asset);
  const urls = [
    `https://github.com/EasyTier/EasyTier/releases/download/v${version}/${asset}`,
  ];
  let ok = false;
  let lastErr;
  for (const url of urls) {
    try {
      await net.downloadFile(url, archive, {
        retries: 2,
        timeout: 180000,
        force: true,
        onProgress: (r, t) => onProgress({ stage: 'download', done: r, total: t, text: '下载 EasyTier 核心' }),
      });
      ok = true;
      break;
    } catch (e) { lastErr = e; }
  }
  if (!ok) throw new Error(`下载 EasyTier 失败: ${lastErr && lastErr.message}`);

  const dir = coreDir();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const zip = new AdmZip(archive);
  zip.extractAllTo(dir, true);
  fs.writeFileSync(marker, version, 'utf8');

  const out = findBins();
  if (!out.core) throw new Error('EasyTier 解压完成但找不到 easytier-core');
  try { fs.chmodSync(out.core, 0o755); } catch (e) { /* ignore */ }
  if (out.cli) { try { fs.chmodSync(out.cli, 0o755); } catch (e) { /* ignore */ } }
  return { ...out, version };
}

/* ---------------- 运行控制 ---------------- */

let proc = null;
let listeners = [];
let logLines = [];

function on(fn) {
  listeners.push(fn);
  return () => { listeners = listeners.filter((f) => f !== fn); };
}

function emit(ev) {
  for (const fn of listeners) {
    try { fn(ev); } catch (e) { /* ignore */ }
  }
}

function isRunning() {
  return !!proc;
}

function getLogs() {
  return logLines.slice(-500).join('');
}

function clearLogs() {
  logLines = [];
}

function parsePeers(text) {
  const peers = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s+(\S+)\s+([\d.]+|-)\s+([\d.]+|-)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/);
    if (m) {
      peers.push({
        ipv4: m[1],
        hostname: m[2],
        cost: m[3],
        latency: m[4],
        loss: m[5],
        rx: m[6],
        tx: m[7],
        proto: m[8],
        natType: m[9],
        id: m[10],
      });
      continue;
    }
    // 宽松匹配：行首是 IP
    const m2 = line.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)/);
    if (m2) peers.push({ ipv4: m2[1], hostname: m2[2], raw: line });
  }
  return peers;
}

function runCli(bin, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve(`${stdout || ''}\n${stderr || ''}`);
    });
  });
}

async function start(opts = {}) {
  if (proc) return { running: true };
  const bins = await ensureCore(opts.onProgress || (() => {}));
  const s = config.getSettings();
  const cfg = s.easytier || {};

  const networkName = (opts.networkName || cfg.networkName || '').trim();
  if (!networkName) throw new Error('请填写网络名称');
  const secret = (opts.networkSecret || cfg.networkSecret || '').trim();
  const peersRaw = opts.peers || cfg.peers || '';
  const peers = String(peersRaw).split(/[\s,]+/).map((p) => p.trim()).filter(Boolean);

  const args = ['--network-name', networkName];
  if (secret) args.push('--network-secret', secret);
  for (const p of peers) args.push('-p', p);
  const virtualIp = (opts.virtualIp || cfg.virtualIp || '').trim();
  if (virtualIp) args.push('-i', virtualIp);
  else args.push('-d');

  logLines = [];
  proc = spawn(bins.core, args, { cwd: coreDir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (d) => {
    const t = d.toString('utf8');
    logLines.push(t);
    if (logLines.length > 2000) logLines.splice(0, 1000);
    emit({ type: 'log', text: t });
  });
  proc.stderr.on('data', (d) => {
    const t = d.toString('utf8');
    logLines.push(t);
    emit({ type: 'log', text: t });
  });
  proc.on('error', (e) => {
    emit({ type: 'error', text: `EasyTier 启动失败: ${e.message}` });
    proc = null;
  });
  proc.on('close', (code) => {
    emit({ type: 'exit', text: `EasyTier 已退出 (code=${code})`, code });
    proc = null;
  });

  return { running: true, args };
}

async function stop() {
  if (proc) {
    try { proc.kill(); } catch (e) { /* ignore */ }
    proc = null;
  }
  return { running: false };
}

async function peers() {
  const bins = findBins();
  if (!bins.cli) return { peers: [], raw: '' };
  const text = await runCli(bins.cli, ['peer']);
  return { peers: parsePeers(text), raw: text };
}

async function node() {
  const bins = findBins();
  if (!bins.cli) return { raw: '' };
  const text = await runCli(bins.cli, ['node']);
  const ipMatch = text.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  return { raw: text, virtualIp: ipMatch ? ipMatch[1] : null };
}

async function route() {
  const bins = findBins();
  if (!bins.cli) return { raw: '' };
  const text = await runCli(bins.cli, ['route']);
  return { raw: text };
}

module.exports = {
  DEFAULT_VERSION,
  ensureCore,
  fetchLatestVersion,
  start,
  stop,
  peers,
  node,
  route,
  isRunning,
  on,
  getLogs,
  clearLogs,
  parsePeers,
  findBins,
};
