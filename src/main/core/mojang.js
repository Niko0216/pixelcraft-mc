'use strict';
/**
 * Mojang 版本元数据：清单、版本 JSON、继承合并、规则判定、文件安装。
 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const { P } = require('./paths');

const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
const OS_ARCH = process.arch === 'ia32' ? 'x86' : process.arch === 'arm64' ? 'arm64' : 'x86_64';

let manifestCache = null;
let manifestCacheAt = 0;

async function getManifest(force = false, opts = {}) {
  const now = Date.now();
  if (!force && manifestCache && now - manifestCacheAt < 5 * 60 * 1000) return manifestCache;
  const data = await net.getJson(net.urlsFor('manifest')[0], {
    timeout: 30000,
    urls: net.urlsFor('manifest'),
    signal: opts.signal,
  });
  manifestCache = data;
  manifestCacheAt = now;
  return data;
}

async function listVersions(opts = {}) {
  const manifest = await getManifest(!!opts.force, { signal: opts.signal });
  const showSnapshots = !!opts.showSnapshots;
  const showOld = !!opts.showOld;
  const out = [];
  for (const v of manifest.versions) {
    if (v.type === 'snapshot' && !showSnapshots) continue;
    if ((v.type === 'old_beta' || v.type === 'old_alpha') && !showOld) continue;
    out.push({ id: v.id, type: v.type, url: v.url, releaseTime: v.releaseTime, time: v.time });
  }
  return {
    latest: manifest.latest,
    versions: out,
  };
}

function versionDir(id) {
  return path.join(P.versions, id);
}

function versionJsonPath(id) {
  return path.join(versionDir(id), `${id}.json`);
}

function isInstalled(id) {
  return fs.existsSync(versionJsonPath(id));
}

function listInstalled() {
  if (!fs.existsSync(P.versions)) return [];
  const out = [];
  for (const name of fs.readdirSync(P.versions)) {
    const f = versionJsonPath(name);
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      out.push({
        id: name,
        type: j.type || 'release',
        inheritsFrom: j.inheritsFrom || null,
        mainClass: j.mainClass || null,
        javaVersion: j.javaVersion || null,
        releaseTime: j.releaseTime || null,
        hasJar: fs.existsSync(path.join(versionDir(name), `${name}.jar`)),
      });
    } catch (e) { /* skip broken */ }
  }
  return out;
}

/** 下载并缓存某版本的 JSON */
async function fetchVersionJson(id, url, opts = {}) {
  const file = versionJsonPath(id);
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* re-download */ }
  }
  let target = url;
  if (!target) {
    const manifest = await getManifest(false, opts);
    const entry = manifest.versions.find((v) => v.id === id);
    if (!entry) throw new Error(`未找到版本 ${id}`);
    target = entry.url;
  }
  const urls = net.urlsFor('versionJson', target);
  const json = await net.getJson(urls[0], { timeout: 30000, urls, signal: opts.signal });
  fs.mkdirSync(versionDir(id), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json, null, 2), 'utf8');
  return json;
}

function readVersionJson(id) {
  const f = versionJsonPath(id);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

/**
 * 沿 inheritsFrom 链合并版本 JSON。
 * 子版本优先：mainClass / arguments 追加在父之后，libraries 合并去重。
 */
function resolveVersion(id, _seen = new Set()) {
  if (_seen.has(id)) throw new Error(`版本继承链存在循环: ${id}`);
  _seen.add(id);
  const self = readVersionJson(id);
  if (!self) throw new Error(`版本 ${id} 未安装`);
  if (!self.inheritsFrom) return { ...self, id, _chain: [id] };

  const parent = resolveVersion(self.inheritsFrom, _seen);
  const merged = { ...parent, ...self };
  merged.id = id;
  merged._chain = [...parent._chain, id];

  // libraries：父在前，子在后，按 name 去重（子覆盖父）
  const libMap = new Map();
  for (const lib of [...(parent.libraries || []), ...(self.libraries || [])]) {
    libMap.set(lib.name + '|' + (lib._classifierKey || ''), lib);
  }
  merged.libraries = [...libMap.values()];

  // arguments：父 + 子
  const pa = parent.arguments || {};
  const sa = self.arguments || {};
  merged.arguments = {
    game: [...(pa.game || []), ...(sa.game || [])],
    jvm: [...(pa.jvm || []), ...(sa.jvm || [])],
  };
  if (pa['default-user-jvm'] || sa['default-user-jvm']) {
    merged.arguments['default-user-jvm'] = [...(pa['default-user-jvm'] || []), ...(sa['default-user-jvm'] || [])];
  }
  if (!merged.assetIndex && parent.assetIndex) merged.assetIndex = parent.assetIndex;
  if (!merged.downloads && parent.downloads) merged.downloads = parent.downloads;
  if (!merged.javaVersion && parent.javaVersion) merged.javaVersion = parent.javaVersion;
  if (!merged.logging && parent.logging) merged.logging = parent.logging;
  return merged;
}

/* ---------------- 规则判定 ---------------- */

function osVersionMatches(range, actual) {
  if (!range) return true;
  const ver = actual || '';
  if (range.min && compareVersion(ver, range.min) < 0) return false;
  if (range.max && compareVersion(ver, range.max) > 0) return false;
  return true;
}

function compareVersion(a, b) {
  const pa = String(a).split(/[.\-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.\-]/).map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

let cachedOsVersion = null;
function getOsVersion() {
  if (cachedOsVersion) return cachedOsVersion;
  if (process.platform === 'win32') {
    cachedOsVersion = require('os').release(); // 10.0.19045
  } else if (process.platform === 'darwin') {
    cachedOsVersion = require('os').release();
  } else {
    cachedOsVersion = require('os').release();
  }
  return cachedOsVersion;
}

/**
 * 判定规则列表是否允许。features 为启动特性集合。
 */
function rulesAllow(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let allowed = false;
  for (const rule of rules) {
    let match = true;
    if (rule.os) {
      if (rule.os.name && rule.os.name !== OS_NAME) match = false;
      if (match && rule.os.arch && rule.os.arch !== OS_ARCH) match = false;
      if (match && rule.os.version) {
        if (rule.os.version.startsWith('^') || rule.os.version.startsWith('$')) {
          const re = new RegExp(rule.os.version);
          if (!re.test(getOsVersion())) match = false;
        } else if (rule.os.versionRange) {
          if (!osVersionMatches(rule.os.versionRange, getOsVersion())) match = false;
        }
      }
      if (match && rule.os.versionRange && !osVersionMatches(rule.os.versionRange, getOsVersion())) match = false;
    }
    if (match && rule.features) {
      for (const [k, v] of Object.entries(rule.features)) {
        if (!!features[k] !== !!v) { match = false; break; }
      }
    }
    if (match) allowed = rule.action === 'allow';
  }
  return allowed;
}

/* ---------------- 库处理 ---------------- */

function mavenToPath(name) {
  const parts = name.split(':');
  const group = parts[0].replace(/\./g, '/');
  const artifact = parts[1];
  const version = parts[2];
  const classifier = parts[3];
  const ext = parts[4] || 'jar';
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  return `${group}/${artifact}/${version}/${file}`;
}

function libraryArtifactPath(lib) {
  if (lib.downloads && lib.downloads.artifact && lib.downloads.artifact.path) {
    return lib.downloads.artifact.path;
  }
  return mavenToPath(lib.name);
}

function libraryArtifactUrl(lib) {
  if (lib.downloads && lib.downloads.artifact && lib.downloads.artifact.url) {
    return lib.downloads.artifact.url;
  }
  if (lib.url) {
    return lib.url.replace(/\/$/, '') + '/' + mavenToPath(lib.name);
  }
  return null;
}

/**
 * 旧式原生库（natives + classifiers）解析
 */
function resolveLegacyNative(lib) {
  if (!lib.natives) return null;
  const key = lib.natives[OS_NAME];
  if (!key) return null;
  const classifier = key.replace('${arch}', process.arch === 'ia32' ? '32' : '64');
  const dl = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[classifier];
  if (!dl) return null;
  return { path: dl.path, url: dl.url, sha1: dl.sha1, size: dl.size, classifier };
}

/**
 * 计算某版本需要下载/使用的库清单。
 * 返回 { classpath: [...], natives: [...], downloads: [...] }
 */
function collectLibraries(version, features = {}) {
  const classpath = [];
  const nativeJars = [];
  const downloads = [];

  for (const lib of version.libraries || []) {
    if (!rulesAllow(lib.rules, features)) continue;

    const artifact = lib.downloads && lib.downloads.artifact;
    const legacyNative = resolveLegacyNative(lib);

    // 主 artifact
    let mainUrl = libraryArtifactUrl(lib);
    let mainPath = libraryArtifactPath(lib);
    let mainSha1 = artifact ? artifact.sha1 : lib.sha1;
    let mainSize = artifact ? artifact.size : lib.size;

    if (mainUrl) {
      const dest = path.join(P.libraries, mainPath);
      downloads.push({ url: mainUrl, dest, sha1: mainSha1, size: mainSize, kind: 'library' });
      classpath.push(dest);
    }

    // 旧式 natives：单独下载并解压
    if (legacyNative) {
      const dest = path.join(P.libraries, legacyNative.path);
      downloads.push({
        url: legacyNative.url,
        dest,
        sha1: legacyNative.sha1,
        size: legacyNative.size,
        kind: 'native-jar',
        extract: lib.extract || null,
      });
      nativeJars.push({ file: dest, extract: lib.extract || null });
    }

    // 新式 natives（26.x）：classifier 直接在 name 里，jar 需进 classpath
    const isNewNative = /:natives-[a-z0-9-]+$/.test(lib.name) || /natives-[a-z0-9-]+\.jar$/.test(mainPath);
    if (isNewNative && mainUrl) {
      nativeJars.push({ file: path.join(P.libraries, mainPath), extract: { exclude: ['META-INF/'] }, newStyle: true });
    }
  }

  return { classpath, nativeJars, downloads };
}

/* ---------------- 资源 ---------------- */

async function fetchAssetIndex(version, opts = {}) {
  const idx = version.assetIndex;
  if (!idx) return null;
  const file = path.join(P.assets, 'indexes', `${idx.id}.json`);
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* redownload */ }
  }
  const urls = net.urlsFor('assetIndex', idx.url);
  const data = await net.getJson(urls[0], { timeout: 60000, urls, signal: opts.signal });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  return data;
}

function assetObjectPath(hash) {
  return path.join(P.assets, 'objects', hash.slice(0, 2), hash);
}

/**
 * 校验已安装版本的完整性：客户端 jar、依赖库、资源索引与资源文件。
 * 返回 { ok, missing: [{kind, name}], checked }
 */
function verifyVersion(id) {
  const missing = [];
  let checked = 0;
  let version;
  try { version = resolveVersion(id); } catch (e) {
    return { ok: false, missing: [{ kind: 'meta', name: `${id} 版本信息缺失` }], checked: 0 };
  }

  const jar = path.join(versionDir(id), `${id}.jar`);
  const clientDl = version.downloads && version.downloads.client;
  if (clientDl) {
    checked++;
    if (!fs.existsSync(jar)) missing.push({ kind: 'client', name: `${id}.jar` });
  }

  const { downloads } = collectLibraries(version, {});
  for (const d of downloads) {
    checked++;
    if (!fs.existsSync(d.dest)) missing.push({ kind: 'library', name: path.basename(d.dest) });
  }

  const indexFile = version.assetIndex
    ? path.join(P.assets, 'indexes', `${version.assetIndex.id}.json`)
    : null;
  if (indexFile) {
    checked++;
    if (!fs.existsSync(indexFile)) {
      missing.push({ kind: 'assetIndex', name: `${version.assetIndex.id}.json` });
    } else {
      try {
        const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        const entries = Object.values(index.objects || {});
        // 资源文件数量多，只统计缺失数量与少量样例
        let missingAssets = 0;
        const samples = [];
        for (const obj of entries) {
          checked++;
          if (!fs.existsSync(assetObjectPath(obj.hash))) {
            missingAssets++;
            if (samples.length < 5) samples.push(obj.hash.slice(0, 12));
          }
        }
        if (missingAssets) {
          missing.push({ kind: 'assets', name: `${missingAssets} 个资源文件`, samples });
        }
      } catch (e) { /* 索引损坏 */ }
    }
  }

  return { ok: missing.length === 0, missing, checked };
}

/* ---------------- 安装 ---------------- */

/**
 * 安装一个版本（会沿继承链安装父版本）。
 * onProgress({ stage, done, total, text })
 * opts: { onProgress, features, url, concurrency, signal }
 */
/** 统一的进度上报：附带字节进度与重试信息（界面据此显示「重试中」） */
function makeReporter(onProgress) {
  return (stage, done, total, text, extra) => {
    try { onProgress({ stage, done, total, text, ...(extra || {}) }); } catch (e) { /* ignore */ }
  };
}

/** 池进度 → 任务进度文本 */
function poolText(base, failed, extra) {
  if (extra && extra.retrying) return `${base}（重试 ${extra.retrying} 个）`;
  if (failed) return `${base}（${failed} 个失败）`;
  return base;
}

/**
 * 补齐某个版本（含继承链）缺失的依赖库。
 * Fabric/Quilt 的加载器库、Forge 安装器没下完的库都靠它兜底。
 */
async function ensureLibraries(id, opts = {}) {
  const { onProgress = () => {}, features = {}, signal, concurrency = 12 } = opts;
  const report = makeReporter(onProgress);
  const version = resolveVersion(id);
  const { downloads } = collectLibraries(version, features);
  const missing = downloads.filter((d) => !fs.existsSync(d.dest));
  if (!missing.length) return { total: downloads.length, downloaded: 0 };

  report('libraries', 0, missing.length, `补齐依赖库（${missing.length} 个）`);
  const pool = new net.DownloadPool(concurrency, { signal, retryRounds: 2 });
  for (const d of missing) {
    const meta = { name: path.basename(d.dest), url: d.url, dest: d.dest, size: d.size };
    let bytes = null;
    pool.add(async () => {
      await net.downloadFile(d.url, d.dest, {
        sha1: d.sha1,
        size: d.size,
        urls: () => net.urlsFor('library', d.url),
        signal,
        retries: 3,
        onProgress: bytes,
      });
      return d;
    }, meta);
    bytes = pool.progressFor(meta);
  }
  pool.onProgress = (done, total, failed, extra) => report('libraries', done, total, poolText('补齐依赖库', failed, extra), extra);
  await pool.run();
  return { total: downloads.length, downloaded: missing.length };
}

async function installVersion(id, opts = {}) {
  const { onProgress = () => {}, features = {}, url, signal } = opts;
  const report = makeReporter(onProgress);

  report('meta', 0, 1, `获取 ${id} 元数据`);
  const json = await fetchVersionJson(id, url, { signal });

  // 递归安装父版本
  if (json.inheritsFrom) {
    report('meta', 0, 1, `安装依赖版本 ${json.inheritsFrom}`);
    await installVersion(json.inheritsFrom, { onProgress, features, concurrency: opts.concurrency, signal });
  }

  const version = resolveVersion(id);

  // 1. 客户端 jar
  const clientDl = version.downloads && version.downloads.client;
  if (clientDl) {
    const dest = path.join(versionDir(id), `${id}.jar`);
    report('client', 0, 1, '下载客户端');
    await net.downloadFile(net.urlsFor('client', clientDl.url)[0], dest, {
      sha1: clientDl.sha1,
      size: clientDl.size,
      urls: () => net.urlsFor('client', clientDl.url),
      signal,
      onProgress: (r, t) => report('client', r, t || clientDl.size, '下载客户端', { bytesDone: r, bytesTotal: t || clientDl.size }),
      onRetry: (info) => report('client', 0, 1, `下载客户端（重试 ${info.attempt}）`),
    });
  }

  // 2. 库
  const { downloads } = collectLibraries(version, features);
  report('libraries', 0, downloads.length, '下载依赖库');
  const pool = new net.DownloadPool(opts.concurrency || 12, { signal, retryRounds: 2 });
  for (const d of downloads) {
    const meta = { name: path.basename(d.dest), url: d.url, dest: d.dest, size: d.size };
    let bytes = null;
    pool.add(async () => {
      await net.downloadFile(d.url, d.dest, {
        sha1: d.sha1,
        size: d.size,
        urls: () => net.urlsFor('library', d.url),
        signal,
        retries: 3,
        onProgress: bytes,
      });
      return d;
    }, meta);
    bytes = pool.progressFor(meta);
  }
  pool.onProgress = (done, total, failed, extra) => report('libraries', done, total, poolText('下载依赖库', failed, extra), extra);
  await pool.run();

  // 3. 资源索引 + 资源文件
  const index = await fetchAssetIndex(version, { signal });
  if (index && index.objects) {
    const entries = Object.entries(index.objects);
    report('assets', 0, entries.length, '下载游戏资源');
    const apool = new net.DownloadPool(opts.concurrency || 12, { signal, retryRounds: 2 });
    for (const [, obj] of entries) {
      const meta = { name: obj.hash.slice(0, 12), url: obj.hash, size: obj.size };
      let bytes = null;
      apool.add(async () => {
        await net.downloadFile(net.urlsFor('asset', obj.hash)[0], assetObjectPath(obj.hash), {
          sha1: obj.hash,
          size: obj.size,
          retries: 3,
          urls: () => net.urlsFor('asset', obj.hash),
          signal,
          onProgress: bytes,
        });
      }, meta);
      bytes = apool.progressFor(meta);
    }
    apool.onProgress = (done, total, failed, extra) => report('assets', done, total, poolText('下载游戏资源', failed, extra), extra);
    await apool.run();

    // 旧版虚拟资源 / map_to_resources
    if (index.virtual || index.map_to_resources) {
      report('assets', 0, 1, '整理旧版资源');
      const targetRoot = index.map_to_resources
        ? path.join(P.root, 'resources')
        : path.join(P.assets, 'virtual', version.assets || version.assetIndex.id);
      for (const [name, obj] of entries) {
        const src = assetObjectPath(obj.hash);
        const dest = path.join(targetRoot, name);
        if (!fs.existsSync(src)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        try { fs.copyFileSync(src, dest); } catch (e) { /* ignore */ }
      }
    }
  }

  // 4. 日志配置
  const logCfg = version.logging && version.logging.client;
  if (logCfg && logCfg.file) {
    const dest = path.join(P.assets, 'log_configs', logCfg.file.id);
    report('logging', 0, 1, '下载日志配置');
    await net.downloadFile(net.urlsFor('assetIndex', logCfg.file.url)[0], dest, {
      sha1: logCfg.file.sha1,
      size: logCfg.file.size,
      urls: () => net.urlsFor('assetIndex', logCfg.file.url),
      signal,
    });
  }

  report('done', 1, 1, '安装完成');
  return { id, version };
}

module.exports = {
  OS_NAME,
  OS_ARCH,
  getManifest,
  listVersions,
  listInstalled,
  isInstalled,
  fetchVersionJson,
  readVersionJson,
  resolveVersion,
  rulesAllow,
  mavenToPath,
  libraryArtifactPath,
  libraryArtifactUrl,
  collectLibraries,
  fetchAssetIndex,
  assetObjectPath,
  verifyVersion,
  installVersion,
  ensureLibraries,
  versionDir,
  versionJsonPath,
  getOsVersion,
};
