'use strict';
/**
 * 整合包（Modrinth .mrpack）导入与导出。
 *
 * 导入策略：
 * - 先装游戏版本与加载器，再创建实例，最后下载包内文件
 * - 单个文件失败不再让整包报废：实例照常创建，失败清单写进实例目录，可随时重试
 * - 同一个整合包重复导入时复用未完成的实例目录，已下好的文件靠校验直接跳过
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const net = require('./net');
const modrinth = require('./modrinth');
const curseforge = require('./curseforge');
const loaders = require('./loaders');
const config = require('./config');
const gamedirs = require('./gamedirs');
const paths = require('./paths');
const { P, instanceDir } = paths;

function newInstanceId() {
  return `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function readIndex(zip) {
  const entry = zip.getEntry('modrinth.index.json');
  if (!entry) throw new Error('不是有效的整合包（缺少 modrinth.index.json）');
  try {
    return JSON.parse(entry.getData().toString('utf8'));
  } catch (e) {
    throw new Error('整合包索引损坏：' + e.message);
  }
}

function detectLoader(deps = {}) {
  if (deps['fabric-loader']) return { loader: 'fabric', loaderVersion: String(deps['fabric-loader']) };
  if (deps['quilt-loader']) return { loader: 'quilt', loaderVersion: String(deps['quilt-loader']) };
  if (deps.neoforge) return { loader: 'neoforge', loaderVersion: String(deps.neoforge) };
  if (deps.forge) return { loader: 'forge', loaderVersion: String(deps.forge) };
  return { loader: 'vanilla', loaderVersion: '' };
}

function safeJoin(base, rel) {
  const target = path.normalize(path.join(base, rel));
  if (!target.startsWith(path.normalize(base))) throw new Error(`整合包内存在非法路径：${rel}`);
  return target;
}

/** 预览整合包信息（不下载） */
function inspectPack(file) {
  const zip = new AdmZip(file);
  const index = readIndex(zip);
  const { loader, loaderVersion } = detectLoader(index.dependencies);
  const files = index.files || [];
  const totalSize = files.reduce((sum, f) => sum + (f.fileSize || 0), 0);
  return {
    name: index.name || path.basename(file, path.extname(file)),
    summary: index.summary || '',
    versionId: index.versionId || '',
    mcVersion: index.dependencies && index.dependencies.minecraft,
    loader,
    loaderVersion,
    fileCount: files.length,
    totalSize,
    overrides: index.overrides || 'overrides',
  };
}

async function resolveLoaderVersion(loader, mcVersion, loaderVersion) {
  if (loader === 'vanilla' || loaderVersion) return loaderVersion;
  if (loader === 'fabric' || loader === 'quilt') {
    const list = await loaders.listLoaderVersions(loader);
    const stable = list.find((v) => v.stable) || list[0];
    return stable ? stable.version : '';
  }
  const list = await loaders.listForgeVersions(loader, mcVersion);
  return list.length ? list[0].version : '';
}

/** 整合包指纹：用于识别「同一个包」，重复导入时复用未完成的实例 */
function packKey(index) {
  const h = crypto.createHash('sha1');
  const files = (index.files || []).map((f) => [f.path, f.hashes && f.hashes.sha1, f.fileSize]);
  h.update(JSON.stringify({ name: index.name, versionId: index.versionId, deps: index.dependencies, files }));
  return h.digest('hex').slice(0, 16);
}

/** 实例内的整合包记录：索引 + 上次失败清单，重试时用 */
function statePath(dir) {
  return path.join(dir, '.pixelcraft', 'pack.json');
}

function readState(dir) {
  try {
    return JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeState(dir, state) {
  const file = statePath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
}

/** 按环境字段筛出需要下载的文件 */
function wantedFiles(index, includeOptional) {
  return (index.files || []).filter((f) => {
    const env = f.env || {};
    if (env.client === 'unsupported') return false;
    if (env.client === 'optional') return includeOptional;
    return true;
  });
}

/**
 * 下载一批已解析好的文件到实例目录（Modrinth 与 CurseForge 共用）。
 * files: [{ path, urls, sha1, size, fallback }]，urls 可以是数组或返回数组的（异步）函数。
 * 返回 { total, downloaded, failed: [{ path, error }] }，单个文件失败不抛错。
 */
async function downloadResolvedFiles(dir, files, opts = {}) {
  const { onProgress = () => {}, signal, concurrency = 12, stageText = '下载整合包文件' } = opts;
  const pool = new net.DownloadPool(concurrency, { signal, retryRounds: 3, tolerateFailures: true });
  for (const f of files) {
    const dest = safeJoin(dir, f.path);
    const meta = { name: f.path, url: Array.isArray(f.urls) ? f.urls[0] : '', dest, size: f.size };
    let bytes = null;
    pool.add(async () => {
      const urls = typeof f.urls === 'function' ? await f.urls() : f.urls;
      const list = (urls || []).filter(Boolean);
      if (!list.length) throw new Error('没有可用下载地址');
      await net.downloadFile(list[0], dest, {
        sha1: f.sha1,
        size: f.size,
        urls: list,
        signal,
        retries: 4,
        onProgress: bytes,
        resolveFallbacks: f.fallback,
      });
    }, meta);
    bytes = pool.progressFor(meta);
  }

  pool.onProgress = (done, total, failed, extra) => {
    const retrying = extra && extra.retrying;
    onProgress({
      stage: 'files',
      done,
      total,
      text: retrying ? `${stageText}（重试 ${retrying} 个）` : (failed ? `${stageText}（${failed} 个失败）` : stageText),
      ...(extra || {}),
    });
  };

  const { failures } = await pool.run();
  return {
    total: files.length,
    downloaded: pool.done,
    failed: failures.map((f) => ({
      path: f.meta && f.meta.name,
      error: f.error && f.error.message ? f.error.message : String(f.error),
    })),
  };
}

/** Modrinth 索引 → 待下载文件列表 */
function modrinthFiles(index, includeOptional, only, signal) {
  return wantedFiles(index, includeOptional)
    .filter((f) => (f.downloads || []).filter(Boolean).length)
    .filter((f) => !only || only.has(f.path))
    .map((f) => {
      const sha1 = f.hashes && f.hashes.sha1;
      return {
        path: f.path,
        urls: (f.downloads || []).filter(Boolean),
        sha1,
        size: f.fileSize,
        fallback: () => modrinth.fallbackUrlsForHash(sha1, { signal }),
      };
    });
}

/** 批量向 Modrinth 重新要一遍地址：索引里的地址失效时每个文件能多一条命 */
async function augmentModrinthUrls(files, signal) {
  const hashes = files.map((f) => f.sha1).filter(Boolean);
  if (!hashes.length) return files;
  let map = {};
  try { map = await modrinth.urlsByHashes(hashes, { signal }); } catch (e) { map = {}; }
  for (const f of files) {
    const extra = map[f.sha1];
    if (extra && extra.length) f.urls = [...new Set([...(f.urls || []), ...extra])];
  }
  return files;
}

/**
 * 下载 Modrinth 整合包内的文件到实例目录。
 * 返回 { total, downloaded, failed: [{ path, error }] }，单个文件失败不抛错。
 */
async function downloadPackFiles(dir, index, opts = {}) {
  const { onProgress = () => {}, signal, concurrency = 12, includeOptional = false, only = null } = opts;
  const files = modrinthFiles(index, includeOptional, only, signal);
  await augmentModrinthUrls(files, signal);
  return downloadResolvedFiles(dir, files, { onProgress, signal, concurrency });
}

/** 解压 overrides 到实例目录 */
function extractOverrides(zip, dir, index) {
  const overrides = (index.overrides || 'overrides').replace(/\/+$/, '');
  let count = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    if (!name.startsWith(`${overrides}/`)) continue;
    const rel = name.slice(overrides.length + 1);
    if (!rel) continue;
    const dest = safeJoin(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
    count++;
  }
  return count;
}

/**
 * 从本地 .mrpack 文件导入整合包，创建（或续用）实例。
 * opts: { onProgress, onLog, signal, name, includeOptional, concurrency, instanceId }
 */
async function importFromFile(file, opts = {}) {
  const { onProgress = () => {}, onLog = () => {}, signal, includeOptional = false } = opts;
  if (!fs.existsSync(file)) throw new Error('整合包文件不存在');

  const zip = new AdmZip(file);
  const index = readIndex(zip);
  const mcVersion = index.dependencies && index.dependencies.minecraft;
  if (!mcVersion) throw new Error('整合包缺少 Minecraft 版本信息');
  const detected = detectLoader(index.dependencies);
  const loader = detected.loader;
  const loaderVersion = await resolveLoaderVersion(loader, mcVersion, detected.loaderVersion);

  // 1. 安装游戏版本与加载器（这一步失败就不建实例，避免留下半成品）
  onProgress({ stage: 'version', done: 0, total: 1, text: `安装游戏版本 ${mcVersion}` });
  const res = await loaders.installLoader(loader, mcVersion, loaderVersion, onProgress, onLog, {
    signal,
    concurrency: opts.concurrency,
  });

  // 2. 复用未完成的同包实例，否则新建
  const key = packKey(index);
  let inst = opts.instanceId ? config.getInstance(opts.instanceId) : null;
  if (!inst) {
    inst = config.getInstances().find((i) => i.packKey === key && i.incomplete) || null;
  }
  if (inst) {
    config.updateInstance(inst.id, {
      versionId: res.versionId,
      mcVersion,
      loader,
      loaderVersion,
      incomplete: true,
    });
  } else {
    const dirFields = gamedirs.normalizeNewInstance(opts);
    inst = config.addInstance({
      id: newInstanceId(),
      name: opts.name || index.name || path.basename(file, path.extname(file)),
      versionId: res.versionId,
      mcVersion,
      loader,
      loaderVersion,
      icon: 'pack',
      createdAt: Date.now(),
      maxMemory: 0,
      minMemory: 0,
      width: 0,
      height: 0,
      accountId: null,
      skinFile: null,
      autoJoin: null,
      jvmArgs: '',
      gameArgs: '',
      packKey: key,
      incomplete: true,
      ...dirFields,
    });
  }
  const dir = paths.ensureInstanceDir(config.getInstance(inst.id));

  // 3. 下载整合包内文件（允许部分失败）
  const dl = await downloadPackFiles(dir, index, {
    onProgress,
    signal,
    concurrency: opts.concurrency,
    includeOptional,
  });

  // 4. 覆盖文件
  onProgress({ stage: 'overrides', done: 0, total: 1, text: '解压覆盖文件' });
  extractOverrides(zip, dir, index);

  // 5. 记录状态：失败清单留给「重试」用
  writeState(dir, { kind: 'modrinth', index, includeOptional, failed: dl.failed, updatedAt: Date.now() });
  const saved = config.updateInstance(inst.id, {
    incomplete: dl.failed.length > 0,
    failedCount: dl.failed.length,
    failedFiles: dl.failed.slice(0, 50),
  });

  onProgress({
    stage: 'done',
    done: 1,
    total: 1,
    text: dl.failed.length ? `导入完成（${dl.failed.length} 个文件失败，可重试）` : '导入完成',
  });
  return {
    instance: saved,
    files: dl.downloaded,
    totalFiles: dl.total,
    failed: dl.failed,
    mcVersion,
    loader,
    loaderVersion,
  };
}

/**
 * 重试某个实例里缺失/失败的整合包文件。
 * 只补校验不通过的文件，已下好的直接跳过。按整合包来源分派。
 */
async function retryFailed(instanceId, opts = {}) {
  const inst = config.getInstance(instanceId);
  if (!inst) throw new Error('实例不存在');
  const dir = instanceDir(instanceId);
  const state = readState(dir);
  if (!state) throw new Error('找不到整合包记录，无法重试（该实例不是由整合包导入的）');
  if (state.kind === 'curseforge') return retryCurseForge(inst, dir, state, opts);
  if (!state.index) throw new Error('找不到整合包记录，无法重试（该实例不是由整合包导入的）');
  return retryModrinth(inst, dir, state, opts);
}

async function retryModrinth(inst, dir, state, opts = {}) {
  const { onProgress = () => {}, signal } = opts;
  const index = state.index;
  const includeOptional = !!state.includeOptional;
  const need = [];
  for (const f of wantedFiles(index, includeOptional)) {
    if (!(f.downloads || []).filter(Boolean).length) continue;
    const dest = safeJoin(dir, f.path);
    if (await net.fileMatches(dest, f.hashes && f.hashes.sha1, f.fileSize)) continue;
    need.push(f);
  }

  if (!need.length) {
    const saved = config.updateInstance(inst.id, { incomplete: false, failedCount: 0, failedFiles: [] });
    writeState(dir, { ...state, failed: [], updatedAt: Date.now() });
    onProgress({ stage: 'done', done: 1, total: 1, text: '没有需要补下的文件' });
    return { instance: saved, retried: 0, failed: [] };
  }

  onProgress({ stage: 'files', done: 0, total: need.length, text: `补下 ${need.length} 个文件` });
  const dl = await downloadPackFiles(dir, index, {
    onProgress,
    signal,
    concurrency: opts.concurrency,
    includeOptional,
    only: new Set(need.map((f) => f.path)),
  });

  writeState(dir, { ...state, failed: dl.failed, updatedAt: Date.now() });
  const saved = config.updateInstance(inst.id, {
    incomplete: dl.failed.length > 0,
    failedCount: dl.failed.length,
    failedFiles: dl.failed.slice(0, 50),
  });
  onProgress({
    stage: 'done',
    done: 1,
    total: 1,
    text: dl.failed.length ? `补下完成（仍有 ${dl.failed.length} 个失败）` : '补下完成',
  });
  return { instance: saved, retried: need.length, failed: dl.failed };
}

/** 从 Modrinth 整合包项目导入（下载 .mrpack 后走本地导入） */
async function importFromModrinth(projectId, versionId, opts = {}) {
  const { onProgress = () => {}, signal } = opts;
  const HEADERS = { 'User-Agent': net.UA };

  let version;
  if (versionId) {
    version = await net.getJson(`${modrinth.API}/version/${versionId}`, { headers: HEADERS, timeout: 30000, signal });
  } else {
    const list = await net.getJson(`${modrinth.API}/project/${projectId}/version`, { headers: HEADERS, timeout: 30000, signal });
    if (!list || !list.length) throw new Error('该整合包没有可用版本');
    version = list[0];
  }

  const file = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
  if (!file) throw new Error('该版本没有可下载文件');

  const cacheDir = path.join(P.cache, 'mrpack');
  fs.mkdirSync(cacheDir, { recursive: true });
  const dest = path.join(cacheDir, file.filename);
  const sha1 = file.hashes && file.hashes.sha1;
  onProgress({ stage: 'pack', done: 0, total: file.size || 1, text: `下载整合包 ${file.filename}` });
  await net.downloadFile(file.url, dest, {
    sha1,
    size: file.size,
    urls: [file.url],
    signal,
    retries: 4,
    timeout: 180000,
    resolveFallbacks: () => modrinth.fallbackUrlsForHash(sha1, { signal }),
    onProgress: (r, t) => onProgress({
      stage: 'pack',
      done: r,
      total: t || file.size || 1,
      bytesDone: r,
      bytesTotal: t || file.size || 1,
      text: `下载整合包 ${file.filename}`,
    }),
    onRetry: (info) => onProgress({ stage: 'pack', done: 0, total: file.size || 1, text: `下载整合包 ${file.filename}（重试 ${info.attempt}）` }),
  });

  return importFromFile(dest, opts);
}

/* ---------------- CurseForge 整合包 ---------------- */

/** CurseForge manifest 里的加载器：形如 forge-47.3.0 / fabric-0.15.0 / neoforge-21.1.77 */
function detectCfLoader(manifest) {
  const list = (manifest.minecraft && manifest.minecraft.modLoaders) || [];
  const primary = list.find((l) => l && l.primary) || list[0];
  const m = /^([a-z]+)-(.+)$/i.exec(String((primary && primary.id) || ''));
  if (!m) return { loader: 'vanilla', loaderVersion: '' };
  const name = m[1].toLowerCase();
  if (!['forge', 'fabric', 'quilt', 'neoforge'].includes(name)) return { loader: 'vanilla', loaderVersion: '' };
  return { loader: name, loaderVersion: m[2] };
}

function cfPackKey(manifest) {
  const h = crypto.createHash('sha1');
  h.update(JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    minecraft: manifest.minecraft,
    files: (manifest.files || []).map((f) => [f.projectID, f.fileID]),
  }));
  return h.digest('hex').slice(0, 16);
}

/** 逐个向 CurseForge 查文件信息（文件名 / 哈希 / 大小 / 直链） */
async function resolveCfFiles(entries, opts = {}) {
  const { signal, concurrency = 8, onProgress = () => {} } = opts;
  const out = [];
  const queue = entries.slice();
  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const e = queue.shift();
      try {
        const info = await curseforge.getFile(e.projectID, e.fileID, { signal });
        out.push({
          projectID: e.projectID,
          fileID: e.fileID,
          filename: info.filename,
          sha1: info.sha1,
          size: info.size,
          url: info.url,
          path: e.path || null,
        });
      } catch (err) {
        out.push({
          projectID: e.projectID,
          fileID: e.fileID,
          path: e.path || null,
          error: err && err.message ? err.message : String(err),
        });
      }
      done++;
      onProgress(done, entries.length);
    }
  };
  const n = Math.max(1, Math.min(concurrency, queue.length || 1));
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

/** 已解析条目 → 下载列表（下载地址现取，避免过期；失败时退到 CDN 直链） */
function cfDownloadList(items, signal) {
  return items
    .filter((r) => !r.error)
    .map((r) => ({
      path: r.path,
      urls: async () => {
        if (r.url) return [r.url];
        try {
          return [await curseforge.downloadUrl(r.projectID, r.fileID, { signal })];
        } catch (e) {
          // API 给不出直链（Key 无效/被限流）时直接退到 CDN 直链
          return curseforge.cdnUrls(r.fileID, r.filename || path.basename(r.path || ''));
        }
      },
      sha1: r.sha1,
      size: r.size,
      fallback: () => curseforge.fallbackUrlsForFile(r.projectID, r.fileID, {
        signal,
        filename: r.filename || path.basename(r.path || ''),
      }),
    }));
}

/**
 * 从 CurseForge 整合包项目导入（manifest.json 格式）。
 * opts: { onProgress, onLog, signal, name, includeOptional, concurrency, instanceId }
 */
async function importFromCurseForge(projectId, fileId, opts = {}) {
  const { onProgress = () => {}, onLog = () => {}, signal, includeOptional = false } = opts;
  if (!fileId) throw new Error('缺少整合包文件 ID');

  // 1. 下载整合包 zip
  const info = await curseforge.getFile(projectId, fileId, { signal });
  const packName = info.filename || `${projectId}-${fileId}.zip`;
  const url = info.url || await curseforge.downloadUrl(projectId, fileId, { signal });
  const cacheDir = path.join(P.cache, 'mrpack');
  fs.mkdirSync(cacheDir, { recursive: true });
  const dest = path.join(cacheDir, packName);
  onProgress({ stage: 'pack', done: 0, total: info.size || 1, text: `下载整合包 ${packName}` });
  await net.downloadFile(url, dest, {
    sha1: info.sha1,
    size: info.size,
    urls: [url],
    signal,
    retries: 4,
    timeout: 180000,
    resolveFallbacks: () => curseforge.fallbackUrlsForFile(projectId, fileId, { signal }),
    onProgress: (r, t) => onProgress({
      stage: 'pack',
      done: r,
      total: t || info.size || 1,
      bytesDone: r,
      bytesTotal: t || info.size || 1,
      text: `下载整合包 ${packName}`,
    }),
    onRetry: (i) => onProgress({ stage: 'pack', done: 0, total: info.size || 1, text: `下载整合包 ${packName}（重试 ${i.attempt}）` }),
  });

  // 2. 读 manifest
  const zip = new AdmZip(dest);
  const entry = zip.getEntry('manifest.json');
  if (!entry) throw new Error('不是有效的 CurseForge 整合包（缺少 manifest.json）');
  let manifest;
  try {
    manifest = JSON.parse(entry.getData().toString('utf8'));
  } catch (e) {
    throw new Error('整合包清单损坏：' + e.message);
  }
  const mcVersion = manifest.minecraft && manifest.minecraft.version;
  if (!mcVersion) throw new Error('整合包缺少 Minecraft 版本信息');
  const detected = detectCfLoader(manifest);
  const loader = detected.loader;
  const loaderVersion = await resolveLoaderVersion(loader, mcVersion, detected.loaderVersion);

  // 3. 安装游戏版本与加载器
  onProgress({ stage: 'version', done: 0, total: 1, text: `安装游戏版本 ${mcVersion}` });
  const res = await loaders.installLoader(loader, mcVersion, loaderVersion, onProgress, onLog, {
    signal,
    concurrency: opts.concurrency,
  });

  // 4. 复用未完成的同包实例，否则新建
  const key = cfPackKey(manifest);
  let inst = opts.instanceId ? config.getInstance(opts.instanceId) : null;
  if (!inst) inst = config.getInstances().find((i) => i.packKey === key && i.incomplete) || null;
  if (inst) {
    config.updateInstance(inst.id, { versionId: res.versionId, mcVersion, loader, loaderVersion, incomplete: true });
  } else {
    const dirFields = gamedirs.normalizeNewInstance(opts);
    inst = config.addInstance({
      id: newInstanceId(),
      name: opts.name || manifest.name || 'CurseForge 整合包',
      versionId: res.versionId,
      mcVersion,
      loader,
      loaderVersion,
      icon: 'pack',
      createdAt: Date.now(),
      maxMemory: 0,
      minMemory: 0,
      width: 0,
      height: 0,
      accountId: null,
      skinFile: null,
      autoJoin: null,
      jvmArgs: '',
      gameArgs: '',
      packKey: key,
      incomplete: true,
      ...dirFields,
    });
  }
  const dir = paths.ensureInstanceDir(config.getInstance(inst.id));

  // 5. 查每个文件的信息（文件名、哈希、大小）
  const entries = (manifest.files || [])
    .filter((f) => includeOptional || !f.isOptional)
    .map((f) => ({ projectID: f.projectID, fileID: f.fileID, path: f.path || null }));
  onProgress({ stage: 'resolve', done: 0, total: entries.length, text: '获取模组文件信息' });
  const resolved = await resolveCfFiles(entries, {
    signal,
    concurrency: 8,
    onProgress: (d, t) => onProgress({ stage: 'resolve', done: d, total: t, text: `获取模组文件信息（${d}/${t}）` }),
  });
  const resolveFailed = resolved
    .filter((r) => r.error)
    .map((r) => ({ path: r.path || `mods/${r.projectID}-${r.fileID}`, error: r.error }));
  const list = resolved
    .filter((r) => !r.error)
    .map((r) => ({ ...r, path: r.path || path.posix.join('mods', r.filename) }));

  // 6. 下载（允许部分失败）
  const dl = await downloadResolvedFiles(dir, cfDownloadList(list, signal), {
    onProgress,
    signal,
    concurrency: opts.concurrency,
  });
  const failed = [...resolveFailed, ...dl.failed];

  // 7. 覆盖文件
  onProgress({ stage: 'overrides', done: 0, total: 1, text: '解压覆盖文件' });
  extractOverrides(zip, dir, { overrides: manifest.overrides || 'overrides' });

  // 8. 记录状态
  writeState(dir, {
    kind: 'curseforge',
    manifest,
    includeOptional,
    resolved: list.map((r) => ({
      path: r.path,
      filename: r.filename,
      projectID: r.projectID,
      fileID: r.fileID,
      sha1: r.sha1,
      size: r.size,
    })),
    failed,
    updatedAt: Date.now(),
  });
  const saved = config.updateInstance(inst.id, {
    incomplete: failed.length > 0,
    failedCount: failed.length,
    failedFiles: failed.slice(0, 50),
  });

  onProgress({
    stage: 'done',
    done: 1,
    total: 1,
    text: failed.length ? `导入完成（${failed.length} 个文件失败，可重试）` : '导入完成',
  });
  return {
    instance: saved,
    files: dl.downloaded,
    totalFiles: entries.length,
    failed,
    mcVersion,
    loader,
    loaderVersion,
  };
}

/** CurseForge 整合包：补下缺失文件 */
async function retryCurseForge(inst, dir, state, opts = {}) {
  const { onProgress = () => {}, signal } = opts;
  const need = [];
  for (const r of state.resolved || []) {
    const dest = safeJoin(dir, r.path);
    if (await net.fileMatches(dest, r.sha1, r.size)) continue;
    need.push(r);
  }

  if (!need.length) {
    const saved = config.updateInstance(inst.id, { incomplete: false, failedCount: 0, failedFiles: [] });
    writeState(dir, { ...state, failed: [], updatedAt: Date.now() });
    onProgress({ stage: 'done', done: 1, total: 1, text: '没有需要补下的文件' });
    return { instance: saved, retried: 0, failed: [] };
  }

  onProgress({ stage: 'files', done: 0, total: need.length, text: `补下 ${need.length} 个文件` });
  const dl = await downloadResolvedFiles(dir, cfDownloadList(need, signal), {
    onProgress,
    signal,
    concurrency: opts.concurrency,
    stageText: '补下整合包文件',
  });
  writeState(dir, { ...state, failed: dl.failed, updatedAt: Date.now() });
  const saved = config.updateInstance(inst.id, {
    incomplete: dl.failed.length > 0,
    failedCount: dl.failed.length,
    failedFiles: dl.failed.slice(0, 50),
  });
  onProgress({
    stage: 'done',
    done: 1,
    total: 1,
    text: dl.failed.length ? `补下完成（仍有 ${dl.failed.length} 个失败）` : '补下完成',
  });
  return { instance: saved, retried: need.length, failed: dl.failed };
}

/**
 * 把实例导出为 .mrpack。
 * 模组等文件放进 overrides（不依赖 Modrinth 托管），任何启动器都能识别。
 */
async function exportPack(instanceId, destFile, opts = {}) {
  const inst = config.getInstance(instanceId);
  if (!inst) throw new Error('实例不存在');
  const dir = instanceDir(instanceId);
  if (!fs.existsSync(dir)) throw new Error('实例目录不存在');

  const deps = { minecraft: inst.mcVersion || inst.versionId };
  if (inst.loader === 'fabric') deps['fabric-loader'] = inst.loaderVersion || '';
  else if (inst.loader === 'quilt') deps['quilt-loader'] = inst.loaderVersion || '';
  else if (inst.loader === 'forge') deps.forge = inst.loaderVersion || '';
  else if (inst.loader === 'neoforge') deps.neoforge = inst.loaderVersion || '';

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: opts.versionId || '1.0.0',
    name: opts.name || inst.name,
    summary: opts.summary || '由 PixelCraft mc 启动器导出',
    files: [],
    dependencies: deps,
  };

  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf8'));

  const include = ['mods', 'resourcepacks', 'shaderpacks', 'config', 'defaultconfigs', 'kubejs', 'options.txt', 'servers.dat'];
  if (opts.includeSaves) include.push('saves');

  let count = 0;
  for (const item of include) {
    const src = path.join(dir, item);
    if (!fs.existsSync(src)) continue;
    const st = fs.statSync(src);
    if (st.isDirectory()) {
      zip.addLocalFolder(src, `overrides/${item}`);
      count += fs.readdirSync(src).length;
    } else {
      zip.addLocalFile(src, 'overrides');
      count++;
    }
  }

  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  zip.writeZip(destFile);
  return { file: destFile, size: fs.statSync(destFile).size, entries: count };
}

module.exports = {
  inspectPack,
  importFromFile,
  importFromModrinth,
  importFromCurseForge,
  retryFailed,
  exportPack,
  detectLoader,
  detectCfLoader,
};
