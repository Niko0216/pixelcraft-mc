'use strict';
/**
 * CurseForge 开放 API 封装：搜索模组/资源包/整合包、列版本、取下载地址。
 * 所有接口都要 API Key（在 https://console.curseforge.com 申请，填到「设置 → 下载」）。
 */
const net = require('./net');
const config = require('./config');
const path = require('path');
const fs = require('fs');
const { instanceDir } = require('./paths');

const API = 'https://api.curseforge.com/v1';
/** Minecraft 的 gameId */
const GAME_ID = 432;

/** 资源类型 → CurseForge classId */
const CLASS_ID = {
  mod: 6,
  resourcepack: 12,
  shader: 6552,
  datapack: 6945,
  modpack: 4471,
};

/** 加载器 → CurseForge modLoaderType */
const LOADER_TYPE = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};

const RELEASE_TYPE = { 1: 'release', 2: 'beta', 3: 'alpha' };

function apiKey() {
  const s = config.getSettings();
  return String(s.curseforgeKey || '').trim();
}

function requireKey() {
  const key = apiKey();
  if (!key) {
    throw new Error('未填写 CurseForge API Key。请到「设置 → 下载 → CurseForge API Key」填写（https://console.curseforge.com 免费申请）');
  }
  return key;
}

function headers() {
  return { 'x-api-key': requireKey(), Accept: 'application/json' };
}

function unwrap(res) {
  return res && Object.prototype.hasOwnProperty.call(res, 'data') ? res.data : res;
}

function mapFile(f) {
  const sha1 = (f.hashes || []).find((h) => String(h.algo).toLowerCase() === 'sha1');
  return {
    id: f.id,
    projectId: f.modId,
    name: f.displayName || f.fileName,
    filename: f.fileName,
    size: f.fileLength,
    datePublished: f.fileDate,
    downloads: f.downloadCount,
    type: RELEASE_TYPE[f.releaseType] || 'release',
    gameVersions: f.gameVersions || [],
    sha1: sha1 ? sha1.value : null,
    url: f.downloadUrl || null,
    dependencies: (f.dependencies || []).map((d) => ({ projectId: d.modId, type: d.relationType })),
  };
}

function mapMod(m) {
  return {
    id: m.id,
    slug: m.slug,
    title: m.name,
    description: m.summary || '',
    body: m.description || '',
    type: Object.keys(CLASS_ID).find((k) => CLASS_ID[k] === m.classId) || 'mod',
    author: (m.authors && m.authors[0] && m.authors[0].name) || '未知',
    downloads: m.downloadCount || 0,
    follows: 0,
    categories: (m.categories || []).map((c) => c.name),
    iconUrl: m.logo && m.logo.url ? m.logo.url : null,
    dateModified: m.dateModified,
    gameVersions: (m.latestFilesIndexes || []).map((i) => i.gameVersion).filter(Boolean),
    loaders: [],
  };
}

async function search(opts = {}) {
  const {
    query = '',
    type = 'mod',
    gameVersion = '',
    loader = '',
    limit = 20,
    offset = 0,
    index = 'relevance',
    signal,
  } = opts;

  const params = new URLSearchParams();
  params.set('gameId', String(GAME_ID));
  params.set('classId', String(CLASS_ID[type] || CLASS_ID.mod));
  if (query) params.set('searchFilter', query);
  if (gameVersion) params.set('gameVersion', gameVersion);
  if (loader && LOADER_TYPE[loader]) params.set('modLoaderType', String(LOADER_TYPE[loader]));
  params.set('pageSize', String(Math.min(50, limit)));
  params.set('index', String(offset));
  // 排序：把界面上的排序项映射到 CurseForge 的 sortField
  // 1 Featured / 2 Popularity / 3 LastUpdated / 4 Name / 5 TotalDownloads
  const SORT_FIELD = { downloads: '5', follows: '2', newest: '3', updated: '3' };
  const field = SORT_FIELD[index];
  if (field) {
    params.set('sortField', field);
    params.set('sortOrder', 'desc');
  }

  const data = unwrap(await net.getJson(`${API}/mods/search?${params.toString()}`, {
    headers: headers(),
    timeout: 30000,
    signal,
  }));
  const list = Array.isArray(data) ? data : [];
  return {
    total: list.length < limit ? offset + list.length : offset + list.length + 1,
    offset,
    limit,
    hits: list.map(mapMod),
  };
}

async function getProject(id, opts = {}) {
  const m = unwrap(await net.getJson(`${API}/mods/${encodeURIComponent(id)}`, {
    headers: headers(),
    timeout: 25000,
    signal: opts.signal,
  }));
  return mapMod(m);
}

async function listFiles(projectId, opts = {}) {
  const { gameVersion = '', loader = '', signal } = opts;
  const params = new URLSearchParams();
  if (gameVersion) params.set('gameVersion', gameVersion);
  if (loader && LOADER_TYPE[loader]) params.set('modLoaderType', String(LOADER_TYPE[loader]));
  params.set('pageSize', '50');
  const q = params.toString();
  const data = unwrap(await net.getJson(`${API}/mods/${encodeURIComponent(projectId)}/files${q ? `?${q}` : ''}`, {
    headers: headers(),
    timeout: 30000,
    signal,
  }));
  const list = Array.isArray(data) ? data : [];
  return list.map(mapFile).sort((a, b) => String(b.datePublished || '').localeCompare(String(a.datePublished || '')));
}

async function getFile(projectId, fileId, opts = {}) {
  const f = unwrap(await net.getJson(`${API}/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, {
    headers: headers(),
    timeout: 25000,
    signal: opts.signal,
  }));
  return mapFile(f);
}

/** 取某个文件的直链（API Key 客户端通常拿不到 file.downloadUrl，需要单独请求） */
async function downloadUrl(projectId, fileId, opts = {}) {
  const data = unwrap(await net.getJson(
    `${API}/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/download-url`,
    { headers: headers(), timeout: 25000, signal: opts.signal }
  ));
  if (!data) throw new Error(`CurseForge 未返回下载地址（${projectId}/${fileId}）`);
  return data;
}

/**
 * CurseForge CDN 直链（不需要 API Key）：
 * fileID 拆成「前段 / 后三位」+ 文件名，例如 10467780 → files/10467/780/xxx.jar。
 * API 的 download-url 拿不到时用它兜底；mediafilez 是当前在用的 CDN，edge 为旧域名。
 */
function cdnUrls(fileId, filename) {
  const id = Number(fileId);
  if (!id || !filename) return [];
  const a = Math.floor(id / 1000);
  const b = id % 1000;
  const name = encodeURIComponent(filename);
  return [
    `https://mediafilez.forgecdn.net/files/${a}/${b}/${name}`,
    `https://edge.forgecdn.net/files/${a}/${b}/${name}`,
  ];
}

/** 备用地址：CDN 直链 + 重新向 API 要一次直链 */
async function fallbackUrlsForFile(projectId, fileId, opts = {}) {
  const out = cdnUrls(fileId, opts.filename);
  try {
    out.push(await downloadUrl(projectId, fileId, opts));
  } catch (e) { /* API 拿不到就只用 CDN 直链 */ }
  return out;
}

/** 资源类型 → 实例内目录 */
const TYPE_DIR = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  datapack: 'datapacks',
};

/** CurseForge 依赖关系：3 = 必需 */
const REQUIRED_RELATION = 3;

function targetDir(instanceId, type) {
  const sub = TYPE_DIR[type];
  if (!sub) throw new Error(`不支持的资源类型: ${type}`);
  const dir = path.join(instanceDir(instanceId), sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 下载某个项目的指定文件到实例目录 */
async function installToInstance(instanceId, projectId, fileId, opts = {}) {
  const { onProgress = () => {}, type, signal } = opts;
  const [project, file] = await Promise.all([
    getProject(projectId, { signal }),
    getFile(projectId, fileId, { signal }),
  ]);
  const projectType = type || project.type;
  const dir = targetDir(instanceId, projectType);
  const dest = path.join(dir, file.filename);
  const url = file.url || await downloadUrl(projectId, fileId, { signal });

  await net.downloadFile(url, dest, {
    sha1: file.sha1,
    size: file.size,
    urls: [url],
    signal,
    retries: 4,
    timeout: 120000,
    resolveFallbacks: () => fallbackUrlsForFile(projectId, fileId, { signal, filename: file.filename }),
    onProgress: (r, t) => onProgress({
      stage: 'file',
      done: r,
      total: t || file.size,
      bytesDone: r,
      bytesTotal: t || file.size,
      text: file.filename,
    }),
    onRetry: (info) => onProgress({ stage: 'file', done: 0, total: file.size || 1, text: `${file.filename}（重试 ${info.attempt}）` }),
  });

  const deps = [];
  if (opts.withDependencies !== false) {
    for (const d of file.dependencies || []) {
      if (d.type !== REQUIRED_RELATION) continue;
      if (!d.projectId) continue;
      deps.push({ projectId: d.projectId, fileId: null });
    }
  }

  return {
    file: dest,
    filename: file.filename,
    projectType,
    projectId,
    projectTitle: project.title,
    fileId,
    dependencies: deps,
  };
}

/** 递归安装必需依赖（依赖只给了项目 ID 时，取该项目最新文件） */
async function installWithDependencies(instanceId, projectId, fileId, opts = {}) {
  const installed = [];
  const queue = [{ projectId, fileId }];
  const seen = new Set();
  const { signal, onProgress = () => {} } = opts;

  while (queue.length) {
    const item = queue.shift();
    const key = `${item.projectId}:${item.fileId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let useFileId = item.fileId;
    if (!useFileId) {
      const files = await listFiles(item.projectId, { signal });
      if (!files.length) continue;
      useFileId = files[0].id;
    }

    const res = await installToInstance(instanceId, item.projectId, useFileId, {
      ...opts,
      signal,
      withDependencies: false,
      onProgress: (p) => onProgress({ ...p }),
    });
    installed.push(res);

    for (const d of res.dependencies) {
      if (!seen.has(`${d.projectId}:`)) queue.push({ projectId: d.projectId, fileId: d.fileId });
    }
  }
  return installed;
}

module.exports = {
  API,
  GAME_ID,
  CLASS_ID,
  LOADER_TYPE,
  TYPE_DIR,
  search,
  getProject,
  listFiles,
  getFile,
  downloadUrl,
  cdnUrls,
  fallbackUrlsForFile,
  installToInstance,
  installWithDependencies,
};
