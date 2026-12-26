'use strict';
/**
 * Java 运行时：检测本机 Java，或从 Mojang 官方下载匹配的运行时。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const net = require('./net');
const { P } = require('./paths');

const PLATFORM_KEY = (() => {
  if (process.platform === 'win32') return process.arch === 'arm64' ? 'windows-arm64' : 'windows-x64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return process.arch === 'ia32' ? 'linux-i386' : 'linux';
})();

function javaExecutableName() {
  return process.platform === 'win32' ? 'javaw.exe' : 'java';
}

/** 常见安装位置扫描 */
function candidatePaths() {
  const list = [];
  if (process.env.JAVA_HOME) {
    list.push(path.join(process.env.JAVA_HOME, 'bin', javaExecutableName()));
  }
  if (process.platform === 'win32') {
    const roots = [
      'C:\\Program Files\\Java',
      'C:\\Program Files\\Eclipse Adoptium',
      'C:\\Program Files\\Microsoft\\jdk',
      'C:\\Program Files\\Amazon Corretto',
      'C:\\Program Files\\BellSoft\\LibericaJDK',
      'C:\\Program Files\\Zulu',
      'C:\\Program Files (x86)\\Java',
    ];
    for (const r of roots) {
      if (!fs.existsSync(r)) continue;
      try {
        for (const d of fs.readdirSync(r)) {
          list.push(path.join(r, d, 'bin', 'javaw.exe'));
        }
      } catch (e) { /* ignore */ }
    }
  } else if (process.platform === 'darwin') {
    list.push('/usr/bin/java');
    const lib = '/Library/Java/JavaVirtualMachines';
    if (fs.existsSync(lib)) {
      try {
        for (const d of fs.readdirSync(lib)) {
          list.push(path.join(lib, d, 'Contents', 'Home', 'bin', 'java'));
        }
      } catch (e) { /* ignore */ }
    }
  } else {
    list.push('/usr/bin/java');
    const jvm = '/usr/lib/jvm';
    if (fs.existsSync(jvm)) {
      try {
        for (const d of fs.readdirSync(jvm)) {
          list.push(path.join(jvm, d, 'bin', 'java'));
        }
      } catch (e) { /* ignore */ }
    }
  }
  return list.filter((p) => fs.existsSync(p));
}

function probeJava(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['-version'], { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      const text = `${stdout || ''}\n${stderr || ''}`;
      const m = text.match(/version "(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
      if (!m) return resolve(null);
      let major = parseInt(m[1], 10);
      if (major === 1) major = parseInt(m[2] || '8', 10);
      resolve({
        path: bin,
        major,
        version: m[0].replace('version ', '').replace(/"/g, ''),
        arch: /64-Bit|aarch64|arm64/i.test(text) ? '64' : '32',
        raw: text.trim().split('\n')[0],
      });
    });
  });
}

async function detectJava() {
  const found = [];
  const seen = new Set();
  const candidates = candidatePaths();
  // PATH 中的 java
  candidates.push('java');
  for (const c of candidates) {
    if (seen.has(c)) continue;
    seen.add(c);
    const info = await probeJava(c);
    if (info) found.push(info);
  }
  found.sort((a, b) => b.major - a.major);
  return found;
}

/** 已下载的运行时列表 */
function listRuntimes() {
  if (!fs.existsSync(P.runtime)) return [];
  const out = [];
  for (const comp of fs.readdirSync(P.runtime)) {
    const dir = path.join(P.runtime, comp);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const ver of fs.readdirSync(dir)) {
      const bin = path.join(dir, ver, 'bin', javaExecutableName());
      const alt = path.join(dir, ver, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
      const use = fs.existsSync(bin) ? bin : alt;
      if (fs.existsSync(use)) out.push({ component: comp, version: ver, path: use });
    }
  }
  return out;
}

function componentForMajor(major) {
  if (major >= 25) return 'java-runtime-epsilon';
  if (major >= 21) return 'java-runtime-delta';
  if (major >= 17) return 'java-runtime-gamma';
  if (major >= 16) return 'java-runtime-alpha';
  return 'jre-legacy';
}

/** Mojang 运行时组件 → 人话说明 */
const COMPONENT_LABEL = {
  'java-runtime-epsilon': 'Java 25（最新，Mojang 官方）',
  'java-runtime-delta': 'Java 21（Mojang 官方）',
  'java-runtime-gamma': 'Java 17（Mojang 官方）',
  'java-runtime-alpha': 'Java 16（Mojang 官方）',
  'jre-legacy': 'Java 8（老版本专用）',
};

/**
 * 下载指定组件的 Java 运行时。
 * opts 可以是进度回调，也可以是 { onProgress, signal }。
 */
async function downloadRuntime(component, opts = {}) {
  const onProgress = typeof opts === 'function' ? opts : (opts.onProgress || (() => {}));
  const signal = typeof opts === 'object' && opts ? opts.signal : undefined;
  const all = await net.getJson(net.urlsFor('runtimeManifest')[0], {
    timeout: 30000,
    urls: net.urlsFor('runtimeManifest'),
    signal,
  });
  const plat = all[PLATFORM_KEY];
  if (!plat || !plat[component] || !plat[component].length) {
    throw new Error(`没有适用于当前平台的 ${component}`);
  }
  const entry = plat[component][0];
  const manifestUrls = net.urlsFor('runtimeFile', entry.manifest.url);
  const manifest = await net.getJson(manifestUrls[0], { timeout: 30000, urls: manifestUrls, signal });
  const versionName = entry.version.name;
  const root = path.join(P.runtime, component, versionName);

  const rawFiles = manifest.files || {};
  // files 可能是「路径 -> 条目」的对象映射，也可能是数组，两种都兼容
  const files = Array.isArray(rawFiles)
    ? rawFiles.map((f) => ({ path: f.path, ...f }))
    : Object.entries(rawFiles).map(([p, v]) => ({ path: p, ...v }));
  const toDownload = files.filter((f) => f.type === 'file' && f.downloads && f.downloads.raw);
  const pool = new net.DownloadPool(8, { signal, retryRounds: 2 });
  for (const f of toDownload) {
    const meta = { name: f.path, size: f.downloads.raw.size };
    let bytes = null;
    pool.add(async () => {
      const dest = path.join(root, f.path);
      await net.downloadFile(f.downloads.raw.url, dest, {
        sha1: f.downloads.raw.sha1,
        size: f.downloads.raw.size,
        urls: () => net.urlsFor('runtimeFile', f.downloads.raw.url),
        signal,
        retries: 3,
        onProgress: bytes,
      });
      if (f.executable) {
        try { fs.chmodSync(dest, 0o755); } catch (e) { /* ignore */ }
      }
    }, meta);
    bytes = pool.progressFor(meta);
  }
  pool.onProgress = (d, t, failed, extra) => {
    const retrying = extra && extra.retrying;
    onProgress({
      stage: 'runtime',
      done: d,
      total: t,
      text: retrying ? `下载 Java 运行时（重试 ${retrying} 个）` : (failed ? `下载 Java 运行时（${failed} 个失败）` : '下载 Java 运行时'),
      ...(extra || {}),
    });
  };
  await pool.run();

  // 目录与符号链接
  for (const f of files) {
    const target = path.join(root, f.path);
    if (f.type === 'directory') {
      fs.mkdirSync(target, { recursive: true });
    } else if (f.type === 'link') {
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (fs.existsSync(target)) fs.unlinkSync(target);
        fs.symlinkSync(f.target, target);
      } catch (e) { /* ignore on Windows without privilege */ }
    }
  }

  const bin = path.join(root, 'bin', javaExecutableName());
  const altBin = path.join(root, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  const exe = fs.existsSync(bin) ? bin : altBin;
  if (!fs.existsSync(exe)) throw new Error('Java 运行时下载完成但找不到可执行文件');
  return { component, version: versionName, path: exe };
}

/**
 * 为某版本挑选合适的 Java：优先用户指定 → 本机满足要求 → 下载官方运行时。
 */
async function ensureJava(version, settings, onProgress = () => {}, opts = {}) {
  const need = (version.javaVersion && version.javaVersion.majorVersion) || 8;
  const component = (version.javaVersion && version.javaVersion.component) || componentForMajor(need);

  // 用户强制指定：直接用它（版本不足只警告，不拦截）
  if (settings.javaMode === 'custom') {
    if (!settings.javaPath) {
      throw new Error('已选择「手动指定 Java」，但没有填写 Java 路径。请到设置里填写，或切回「自动」。');
    }
    if (!fs.existsSync(settings.javaPath)) {
      throw new Error(`指定的 Java 路径不存在：${settings.javaPath}\n请到设置里重新选择，或切回「自动」。`);
    }
    const info = await probeJava(settings.javaPath);
    if (!info) {
      throw new Error(`指定的路径不是有效的 Java 可执行文件：${settings.javaPath}\n请到设置里重新选择，或切回「自动」。`);
    }
    return {
      path: settings.javaPath,
      major: info.major,
      source: 'custom',
      warning: info.major < need ? `该版本需要 Java ${need}+，当前指定的是 Java ${info.major}，可能无法启动` : undefined,
    };
  }

  // 自动模式下，用户填了路径也作为优先候选
  if (settings.javaPath && fs.existsSync(settings.javaPath)) {
    const info = await probeJava(settings.javaPath);
    if (info && info.major >= need) return { path: settings.javaPath, major: info.major, source: 'custom' };
  }

  const local = await detectJava();
  const ok = local.find((j) => j.major >= need && j.arch === '64');
  if (ok) return { path: ok.path, major: ok.major, source: 'system' };

  // 已下载的运行时：组件对得上直接用；对不上时实测主版本，够用才用
  const runtimes = listRuntimes();
  const exact = runtimes.find((r) => r.component === component);
  if (exact) return { path: exact.path, major: need, source: 'runtime' };
  for (const r of runtimes) {
    const info = await probeJava(r.path);
    if (info && info.major >= need && info.arch === '64') {
      return { path: r.path, major: info.major, source: 'runtime' };
    }
  }

  if (settings.autoDownloadJava === false) {
    throw new Error(`未找到 Java ${need}+，请在设置中指定 Java 路径或开启自动下载`);
  }
  const dl = await downloadRuntime(component, { onProgress, signal: opts.signal });
  return { path: dl.path, major: need, source: 'downloaded' };
}

/**
 * 检测某游戏版本所需的 Java，并给出当前可用情况。
 * 返回：{ need, component, componentLabel, satisfied, source, candidates, recommended }
 */
async function inspectForVersion(version) {
  const need = (version.javaVersion && version.javaVersion.majorVersion) || 8;
  const component = (version.javaVersion && version.javaVersion.component) || componentForMajor(need);

  const local = await detectJava();
  const runtimes = listRuntimes();

  // 已在本地、且满足版本要求的运行时
  const rtOk = runtimes.find((r) => r.component === component);
  const rtAny = rtOk || runtimes.find((r) => r.component !== component) || null;

  const localOk = local.find((j) => j.major >= need && j.arch === '64') || null;

  let source = null;
  if (localOk) source = 'system';
  else if (rtOk) source = 'runtime';

  return {
    versionId: version.id,
    need,
    component,
    componentLabel: COMPONENT_LABEL[component] || component,
    satisfied: !!source,
    source,
    localOk,
    runtimeOk: rtOk || null,
    local,
    runtimes,
    recommended: rtAny ? null : component,
  };
}

module.exports = {
  PLATFORM_KEY,
  COMPONENT_LABEL,
  detectJava,
  listRuntimes,
  downloadRuntime,
  ensureJava,
  inspectForVersion,
  probeJava,
  componentForMajor,
  javaExecutableName,
};
