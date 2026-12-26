'use strict';
/**
 * 资源中心：基于 Modrinth 开放 API 下载模组、资源包、光影、数据包，并管理实例内已装内容。
 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const { P, instanceDir } = require('./paths');

const API = 'https://api.modrinth.com/v2';
const HEADERS = { 'User-Agent': net.UA };

/** 资源类型 → 实例内目录 */
const TYPE_DIR = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  datapack: 'datapacks',
};

const TYPE_LABEL = {
  mod: '模组',
  resourcepack: '资源包',
  shader: '光影',
  datapack: '数据包',
  modpack: '整合包',
};

function buildFacets({ type, gameVersion, loader }) {
  const facets = [];
  if (type) facets.push([`project_type:${type}`]);
  if (gameVersion) facets.push([`versions:${gameVersion}`]);
  if (loader && loader !== 'vanilla') facets.push([`categories:${loader}`]);
  return JSON.stringify(facets);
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
    categories = [],
    signal,
  } = opts;
  const params = new URLSearchParams();
  if (query) params.set('query', query);
  const facets = JSON.parse(buildFacets({ type, gameVersion, loader }));
  for (const c of categories) if (c) facets.push([`categories:${c}`]);
  params.set('facets', JSON.stringify(facets));
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  params.set('index', index);
  const data = await net.getJson(`${API}/search?${params.toString()}`, { headers: HEADERS, timeout: 30000, signal });
  return {
    total: data.total_hits,
    offset: data.offset,
    limit: data.limit,
    hits: (data.hits || []).map((h) => ({
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      type: h.project_type,
      author: h.author,
      downloads: h.downloads,
      follows: h.follows,
      categories: h.categories || [],
      versions: h.versions || [],
      iconUrl: h.icon_url,
      dateModified: h.date_modified,
    })),
  };
}

async function getProject(id, opts = {}) {
  const p = await net.getJson(`${API}/project/${id}`, { headers: HEADERS, timeout: 25000, signal: opts.signal });
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    body: p.body,
    type: p.project_type,
    downloads: p.downloads,
    followers: p.followers,
    categories: p.categories || [],
    license: p.license && p.license.id,
    sourceUrl: p.source_url,
    issuesUrl: p.issues_url,
    wikiUrl: p.wiki_url,
    iconUrl: p.icon_url,
    gallery: (p.gallery || []).map((g) => g.url),
    gameVersions: p.game_versions || [],
    loaders: p.loaders || [],
  };
}

async function listVersions(projectId, { gameVersion, loader, signal } = {}) {
  const params = new URLSearchParams();
  if (gameVersion) params.set('game_versions', JSON.stringify([gameVersion]));
  if (loader && loader !== 'vanilla') params.set('loaders', JSON.stringify([loader]));
  const q = params.toString();
  const list = await net.getJson(`${API}/project/${projectId}/version${q ? '?' + q : ''}`, {
    headers: HEADERS,
    timeout: 30000,
    signal,
  });
  return (list || []).map((v) => ({
    id: v.id,
    projectId: v.project_id,
    name: v.name,
    versionNumber: v.version_number,
    type: v.version_type,
    loaders: v.loaders || [],
    gameVersions: v.game_versions || [],
    datePublished: v.date_published,
    downloads: v.downloads,
    changelog: v.changelog,
    dependencies: (v.dependencies || []).map((d) => ({
      projectId: d.project_id,
      versionId: d.version_id,
      type: d.dependency_type,
      fileName: d.file_name,
    })),
    files: (v.files || []).map((f) => ({
      filename: f.filename,
      url: f.url,
      size: f.size,
      primary: !!f.primary,
      sha1: f.hashes && f.hashes.sha1,
    })),
  }));
}

/**
 * 按文件哈希向 Modrinth 重新要下载地址。
 * CDN 上的旧地址失效（403/404）或被重定向到坏节点时，用它拿新的可用地址。
 */
async function fallbackUrlsForHash(sha1, opts = {}) {
  if (!sha1) return [];
  try {
    const v = await net.getJson(`${API}/version_file/${sha1}?algorithm=sha1`, {
      headers: HEADERS,
      timeout: 20000,
      signal: opts.signal,
      retries: 2,
    });
    const files = (v && v.files) || [];
    const match = files.find((f) => f.hashes && f.hashes.sha1 === sha1) || files[0];
    return match && match.url ? [match.url] : [];
  } catch (e) {
    return [];
  }
}

/**
 * 批量按哈希取下载地址：一次请求给一批文件重新要 URL。
 * 整合包索引里的地址失效（CDN 换路径、文件被重新上传）时，用它整体兜底。
 */
async function urlsByHashes(hashes, opts = {}) {
  const list = [...new Set((hashes || []).filter(Boolean))];
  const out = {};
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    try {
      const res = await net.postJson(`${API}/version_files`, { hashes: chunk, algorithm: 'sha1' }, {
        headers: HEADERS,
        timeout: 30000,
        signal: opts.signal,
      });
      for (const [hash, version] of Object.entries(res || {})) {
        const files = (version && version.files) || [];
        const match = files.find((f) => f.hashes && f.hashes.sha1 === hash) || files[0];
        if (match && match.url) out[hash] = [match.url];
      }
    } catch (e) { /* 批量失败就退回逐个解析 */ }
  }
  return out;
}

function targetDir(instanceId, type) {
  const sub = TYPE_DIR[type];
  if (!sub) throw new Error(`不支持的资源类型: ${type}`);
  const dir = path.join(instanceDir(instanceId), sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 下载某项目的指定版本到实例目录。
 */
async function installToInstance(instanceId, projectId, versionId, opts = {}) {
  const { onProgress = () => {}, type, signal } = opts;
  let version;
  if (versionId) {
    version = await net.getJson(`${API}/version/${versionId}`, { headers: HEADERS, timeout: 30000, signal });
  } else {
    const list = await listVersions(projectId, { ...opts, signal });
    if (!list.length) throw new Error('没有匹配当前游戏版本/加载器的版本');
    version = await net.getJson(`${API}/version/${list[0].id}`, { headers: HEADERS, timeout: 30000, signal });
  }

  const project = await net.getJson(`${API}/project/${version.project_id}`, { headers: HEADERS, timeout: 25000, signal });
  const projectType = type || project.project_type;
  const dir = targetDir(instanceId, projectType);

  const file = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
  if (!file) throw new Error('该版本没有可下载文件');

  const dest = path.join(dir, file.filename);
  const sha1 = file.hashes && file.hashes.sha1;
  await net.downloadFile(file.url, dest, {
    sha1,
    size: file.size,
    urls: [file.url],
    signal,
    retries: 4,
    resolveFallbacks: () => fallbackUrlsForHash(sha1, { signal }),
    onProgress: (r, t) => onProgress({ stage: 'file', done: r, total: t || file.size, bytesDone: r, bytesTotal: t || file.size, text: file.filename }),
    onRetry: (info) => onProgress({ stage: 'file', done: 0, total: file.size || 1, text: `${file.filename}（重试 ${info.attempt}）` }),
    timeout: 120000,
  });

  // 必需依赖
  const deps = [];
  if (opts.withDependencies !== false) {
    for (const d of version.dependencies || []) {
      if (d.dependency_type !== 'required') continue;
      if (!d.project_id) continue;
      deps.push({ projectId: d.project_id, versionId: d.version_id });
    }
  }

  return {
    file: dest,
    filename: file.filename,
    projectType,
    projectId: version.project_id,
    projectTitle: project.title,
    versionId: version.id,
    versionNumber: version.version_number,
    dependencies: deps,
  };
}

/** 递归安装依赖 */
async function installWithDependencies(instanceId, projectId, versionId, opts = {}) {
  const installed = [];
  const queue = [{ projectId, versionId }];
  const seen = new Set();
  const { signal, onProgress = () => {} } = opts;

  while (queue.length) {
    const item = queue.shift();
    const key = `${item.projectId}:${item.versionId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const res = await installToInstance(instanceId, item.projectId, item.versionId, {
      ...opts,
      signal,
      withDependencies: false,
      onProgress: (p) => onProgress({ ...p, text: `${p.text || ''}` }),
    });
    installed.push(res);

    for (const d of res.dependencies) {
      if (!seen.has(`${d.projectId}:${d.versionId || ''}`)) {
        queue.push({ projectId: d.projectId, versionId: d.versionId });
      }
    }
  }
  return installed;
}

/* ---------------- 已安装内容管理 ---------------- */

function listInstalled(instanceId, type) {
  const sub = TYPE_DIR[type];
  if (!sub) return [];
  const dir = path.join(instanceDir(instanceId), sub);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isFile()) continue;
    const disabled = name.endsWith('.disabled');
    const realName = disabled ? name.slice(0, -'.disabled'.length) : name;
    if (!/\.(jar|zip|png|mcpack|json)$/i.test(realName)) continue;
    out.push({
      name: realName,
      fileName: name,
      path: full,
      size: st.size,
      mtime: st.mtimeMs,
      enabled: !disabled,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function setEnabled(instanceId, type, fileName, enabled) {
  const dir = path.join(instanceDir(instanceId), TYPE_DIR[type]);
  if (!path.basename(fileName) || fileName.includes('..')) throw new Error('非法文件名');
  const bare = fileName.replace(/\.disabled$/, '');
  const disabledName = `${bare}.disabled`;
  // 兼容传入「带 .disabled」或「不带」两种写法
  let from = path.join(dir, fileName);
  if (!fs.existsSync(from)) {
    const alt = path.join(dir, fileName.endsWith('.disabled') ? bare : disabledName);
    if (fs.existsSync(alt)) from = alt;
    else throw new Error('文件不存在');
  }
  const to = path.join(dir, enabled ? bare : disabledName);
  if (path.basename(from) !== path.basename(to)) fs.renameSync(from, to);
  return path.basename(to);
}

function removeFile(instanceId, type, fileName) {
  const dir = path.join(instanceDir(instanceId), TYPE_DIR[type]);
  const full = path.join(dir, fileName);
  if (!full.startsWith(dir)) throw new Error('非法路径');
  if (fs.existsSync(full)) fs.unlinkSync(full);
  return true;
}

function openFolder(instanceId, type) {
  const { shell } = require('electron');
  const dir = type ? path.join(instanceDir(instanceId), TYPE_DIR[type]) : instanceDir(instanceId);
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
  return dir;
}

module.exports = {
  API,
  TYPE_DIR,
  TYPE_LABEL,
  search,
  getProject,
  listVersions,
  fallbackUrlsForHash,
  urlsByHashes,
  installToInstance,
  installWithDependencies,
  listInstalled,
  setEnabled,
  removeFile,
  openFolder,
  targetDir,
};
