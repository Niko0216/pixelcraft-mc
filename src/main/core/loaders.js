'use strict';
/**
 * Mod 加载器：Fabric / Quilt（直接生成版本 JSON）与 Forge / NeoForge（运行官方安装器）。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const net = require('./net');
const mojang = require('./mojang');
const java = require('./java');
const config = require('./config');
const { P } = require('./paths');

const LOADERS = [
  { id: 'vanilla', name: '原版（无加载器）' },
  { id: 'fabric', name: 'Fabric' },
  { id: 'quilt', name: 'Quilt' },
  { id: 'neoforge', name: 'NeoForge' },
  { id: 'forge', name: 'Forge' },
];

/* ---------------- Fabric / Quilt ---------------- */

const META = {
  fabric: {
    base: 'https://meta.fabricmc.net/v2',
    loaders: 'https://meta.fabricmc.net/v2/versions/loader',
    profile: (mc, loader) => `https://meta.fabricmc.net/v2/versions/loader/${mc}/${loader}/profile/json`,
  },
  quilt: {
    base: 'https://meta.quiltmc.org/v3',
    loaders: 'https://meta.quiltmc.org/v3/versions/loader',
    profile: (mc, loader) => `https://meta.quiltmc.org/v3/versions/loader/${mc}/${loader}/profile/json`,
  },
};

async function listLoaderVersions(loader) {
  if (!META[loader]) return [];
  const data = await net.getJson(META[loader].loaders, { timeout: 25000 });
  return data.map((d) => ({ version: d.version, stable: !!d.stable }));
}

async function listLoaderGameVersions(loader) {
  const url = loader === 'fabric'
    ? 'https://meta.fabricmc.net/v2/versions/game'
    : 'https://meta.quiltmc.org/v3/versions/game';
  const data = await net.getJson(url, { timeout: 25000 });
  return data.map((d) => ({ version: d.version, stable: !!d.stable }));
}

async function installFabricLike(loader, mcVersion, loaderVersion, onProgress = () => {}, opts = {}) {
  const profile = await net.getJson(META[loader].profile(mcVersion, loaderVersion), { timeout: 30000, signal: opts.signal });
  const id = profile.id || `${loader}-loader-${loaderVersion}-${mcVersion}`;
  profile.id = id;
  profile.inheritsFrom = profile.inheritsFrom || mcVersion;

  const dir = mojang.versionDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(mojang.versionJsonPath(id), JSON.stringify(profile, null, 2), 'utf8');

  // 父版本必须存在
  if (!mojang.isInstalled(mcVersion)) {
    onProgress({ stage: 'parent', done: 0, total: 1, text: `安装原版 ${mcVersion}` });
    await mojang.installVersion(mcVersion, { onProgress, signal: opts.signal, concurrency: opts.concurrency });
  }

  // 加载器自身的依赖库（loader / intermediary 等）必须一起下好，否则启动时找不到类
  onProgress({ stage: 'loader', done: 0, total: 1, text: `下载 ${loader} 依赖库` });
  await mojang.ensureLibraries(id, { onProgress, signal: opts.signal, concurrency: opts.concurrency });

  onProgress({ stage: 'loader', done: 1, total: 1, text: `${loader} 配置已生成` });
  return { versionId: id, loader, loaderVersion, mcVersion };
}

/* ---------------- Forge / NeoForge ---------------- */

const FORGE_SOURCES = {
  forge: {
    list: (mc) => [
      `https://bmclapi2.bangbang93.com/forge/minecraft/${mc}`,
      `https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json`,
    ],
    installer: (mc, ver) => [
      `https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/${mc}-${ver}/forge-${mc}-${ver}-installer.jar`,
      `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${ver}/forge-${mc}-${ver}-installer.jar`,
    ],
  },
  neoforge: {
    list: (mc) => [
      `https://bmclapi2.bangbang93.com/neoforge/list/${mc}`,
      `https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.json`,
    ],
    installer: (mc, ver) => [
      `https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`,
      `https://maven.neoforged.net/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`,
    ],
  },
};

async function listForgeVersions(loader, mcVersion) {
  const src = FORGE_SOURCES[loader];
  let lastErr;
  for (const url of src.list(mcVersion)) {
    try {
      const data = await net.getJson(url, { timeout: 30000 });
      if (loader === 'forge') {
        if (Array.isArray(data)) {
          return data
            .map((d) => ({ version: d.version, raw: d.rawVersion || d.version, stable: true }))
            .filter((d) => d.version);
        }
        // maven-metadata 兜底
        const all = (data.versions || []).filter((v) => v.startsWith(`${mcVersion}-`));
        return all.map((v) => ({ version: v.slice(mcVersion.length + 1), raw: v, stable: true })).reverse();
      }
      // neoforge
      if (Array.isArray(data)) {
        return data.map((d) => ({ version: d.version, raw: d.rawVersion || d.version, stable: true }));
      }
      const all = (data.versions || []).filter((v) => v.startsWith(`${mcVersion}.`));
      return all.map((v) => ({ version: v, raw: `neoforge-${v}`, stable: true })).reverse();
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`获取 ${loader} 版本列表失败: ${lastErr && lastErr.message}`);
}

/** 让安装器（Java 进程）也走启动器配置的代理 */
function proxyJvmArgs() {
  const raw = net.getProxy();
  if (!raw) return [];
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
    const host = u.hostname;
    const port = u.port || (u.protocol === 'https:' ? 443 : 80);
    return [
      `-Dhttp.proxyHost=${host}`,
      `-Dhttp.proxyPort=${port}`,
      `-Dhttps.proxyHost=${host}`,
      `-Dhttps.proxyPort=${port}`,
      '-Dhttp.nonProxyHosts=localhost|127.*|[::1]',
    ];
  } catch (e) {
    return [];
  }
}

function proxyEnv() {
  const raw = net.getProxy();
  if (!raw) return {};
  return { HTTP_PROXY: raw, HTTPS_PROXY: raw, http_proxy: raw, https_proxy: raw };
}

function runInstaller(javaPath, installerJar, targetDir, onLog, opts = {}) {
  return new Promise((resolve, reject) => {
    const args = [...(opts.jvmArgs || []), '-jar', installerJar, '--installClient', targetDir];
    const child = execFile(javaPath, args, {
      cwd: path.dirname(installerJar),
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 20 * 60 * 1000,
      env: { ...process.env, ...(opts.env || {}) },
      signal: opts.signal,
    }, (err, stdout, stderr) => {
      if (onLog) onLog(`${stdout || ''}\n${stderr || ''}`);
      if (err) {
        if (err.name === 'AbortError' || (opts.signal && opts.signal.aborted)) {
          return reject(new Error('安装器已取消'));
        }
        return reject(new Error(`安装器执行失败: ${err.message}\n${(stderr || stdout || '').slice(-800)}`));
      }
      resolve({ stdout, stderr });
    });
    if (child.stdout) child.stdout.on('data', (d) => onLog && onLog(d.toString('utf8')));
    if (child.stderr) child.stderr.on('data', (d) => onLog && onLog(d.toString('utf8')));
  });
}

async function installForgeLike(loader, mcVersion, loaderVersion, onProgress = () => {}, onLog = () => {}, opts = {}) {
  const src = FORGE_SOURCES[loader];
  const settings = config.getSettings();
  const { signal, concurrency } = opts;

  // 确保原版已安装
  if (!mojang.isInstalled(mcVersion)) {
    onProgress({ stage: 'parent', done: 0, total: 1, text: `安装原版 ${mcVersion}` });
    await mojang.installVersion(mcVersion, { onProgress, signal, concurrency });
  }

  // 下载安装器
  const jar = path.join(P.cache, `${loader}-${mcVersion}-${loaderVersion}-installer.jar`);
  let downloaded = false;
  let lastErr;
  for (const url of src.installer(mcVersion, loaderVersion)) {
    try {
      onProgress({ stage: 'installer', done: 0, total: 1, text: '下载安装器' });
      await net.downloadFile(url, jar, {
        retries: 2,
        timeout: 120000,
        signal,
        onProgress: (r, t) => onProgress({ stage: 'installer', done: r, total: t, bytesDone: r, bytesTotal: t, text: '下载安装器' }),
        onRetry: (info) => onProgress({ stage: 'installer', done: 0, total: 1, text: `下载安装器（重试 ${info.attempt}）` }),
      });
      downloaded = true;
      break;
    } catch (e) { lastErr = e; }
  }
  if (!downloaded) throw new Error(`下载 ${loader} 安装器失败: ${lastErr && lastErr.message}`);

  // 需要 Java 17+ 运行安装器
  const version = mojang.resolveVersion(mcVersion);
  const need = Math.max(17, (version.javaVersion && version.javaVersion.majorVersion) || 17);
  const javaInfo = await java.ensureJava({ javaVersion: { majorVersion: need } }, settings, onProgress, { signal });

  onProgress({ stage: 'install', done: 0, total: 1, text: '运行安装器（可能需要几分钟）' });
  const startedAt = Date.now();
  const heartbeat = setInterval(() => {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    onProgress({ stage: 'install', done: 0, total: 1, text: `运行安装器（已用时 ${Math.floor(sec / 60)} 分 ${sec % 60} 秒）` });
  }, 2000);
  if (heartbeat.unref) heartbeat.unref();
  try {
    await runInstaller(javaInfo.path, jar, P.root, onLog, {
      jvmArgs: proxyJvmArgs(),
      env: proxyEnv(),
      signal,
    });
  } finally {
    clearInterval(heartbeat);
  }

  // 找到安装器生成的版本
  const installed = mojang.listInstalled();
  const expected = loader === 'forge'
    ? `${mcVersion}-forge-${loaderVersion}`
    : `neoforge-${loaderVersion}`;
  let found = installed.find((v) => v.id === expected);
  if (!found) {
    // 兜底：找最新的、继承自该 MC 版本的条目
    const candidates = installed
      .filter((v) => v.inheritsFrom === mcVersion && /forge/i.test(v.id))
      .sort((a, b) => String(b.releaseTime || '').localeCompare(String(a.releaseTime || '')));
    found = candidates[0];
  }
  if (!found) throw new Error('安装器已运行，但未找到生成的版本，请检查日志');

  // 安装器自己下的库可能不全或中途失败：按版本 JSON 补齐一遍
  await mojang.ensureLibraries(found.id, { onProgress, signal, concurrency });

  onProgress({ stage: 'done', done: 1, total: 1, text: '安装完成' });
  return { versionId: found.id, loader, loaderVersion, mcVersion };
}

/**
 * 统一安装入口
 */
async function installLoader(loader, mcVersion, loaderVersion, onProgress = () => {}, onLog = () => {}, opts = {}) {
  if (loader === 'vanilla' || !loader) {
    await mojang.installVersion(mcVersion, { onProgress, signal: opts.signal, concurrency: opts.concurrency });
    return { versionId: mcVersion, loader: 'vanilla', mcVersion };
  }
  if (loader === 'fabric' || loader === 'quilt') {
    return installFabricLike(loader, mcVersion, loaderVersion, onProgress, opts);
  }
  if (loader === 'forge' || loader === 'neoforge') {
    return installForgeLike(loader, mcVersion, loaderVersion, onProgress, onLog, opts);
  }
  throw new Error(`未知加载器: ${loader}`);
}

module.exports = {
  LOADERS,
  listLoaderVersions,
  listLoaderGameVersions,
  listForgeVersions,
  installLoader,
  installFabricLike,
  installForgeLike,
};
