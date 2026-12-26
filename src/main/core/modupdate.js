'use strict';
/**
 * 模组更新：通过文件指纹（SHA1）向 Modrinth 查询已装模组，
 * 找出适配当前游戏版本与加载器的更新版本，并支持一键替换。
 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const modrinth = require('./modrinth');
const { instanceDir } = require('./paths');

const BATCH = 100;
const HEADERS = { 'User-Agent': net.UA };

function modsDir(instanceId) {
  return path.join(instanceDir(instanceId), 'mods');
}

/** 列出实例里的模组文件（含被禁用的） */
function listModFiles(instanceId) {
  const dir = modsDir(instanceId);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/\.jar(\.disabled)?$/i.test(name)) continue;
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isFile()) continue;
    out.push({
      file: name,
      path: full,
      size: st.size,
      enabled: !name.endsWith('.disabled'),
    });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

async function hashAll(files, { concurrency = 6, signal } = {}) {
  const queue = files.slice();
  const worker = async () => {
    while (queue.length) {
      if (signal && signal.aborted) throw new net.AbortedError();
      const f = queue.shift();
      f.sha1 = await net.sha1File(f.path);
    }
  };
  const n = Math.max(1, Math.min(concurrency, files.length || 1));
  await Promise.all(Array.from({ length: n }, worker));
  return files;
}

/** 分批调用 Modrinth 的批量指纹接口 */
async function postBatches(apiBase, endpoint, body, hashes, opts = {}) {
  const out = {};
  for (let i = 0; i < hashes.length; i += BATCH) {
    const chunk = hashes.slice(i, i + BATCH);
    const data = await net.withRetry(
      () => net.postJson(
        `${apiBase}${endpoint}`,
        { ...body, hashes: chunk, algorithm: 'sha1' },
        { headers: HEADERS, timeout: 40000, signal: opts.signal }
      ),
      { retries: 3, signal: opts.signal }
    );
    Object.assign(out, data || {});
  }
  return out;
}

async function fetchProjects(apiBase, ids, opts = {}) {
  if (!ids.length) return {};
  try {
    const list = await net.getJson(
      `${apiBase}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`,
      { headers: HEADERS, timeout: 30000, signal: opts.signal }
    );
    const map = {};
    for (const p of list || []) map[p.id] = p;
    return map;
  } catch (e) {
    return {};
  }
}

/**
 * 检查可更新的模组。
 * opts: { mcVersion, loader, includeDisabled, signal, apiBase, onProgress }
 */
async function checkUpdates(instanceId, opts = {}) {
  const {
    mcVersion,
    loader,
    includeDisabled = false,
    signal,
    apiBase = modrinth.API,
    onProgress = () => {},
  } = opts;

  const dir = modsDir(instanceId);
  const files = listModFiles(instanceId).filter((f) => includeDisabled || f.enabled);
  if (!files.length) {
    return { dir, total: 0, checked: 0, upToDate: 0, items: [], unknown: [], installedProjectIds: [] };
  }

  onProgress({ stage: 'hash', done: 0, total: files.length, text: '正在读取模组指纹' });
  await hashAll(files, { signal });
  const hashes = files.map((f) => f.sha1);

  onProgress({ stage: 'query', done: 0, total: 2, text: '正在识别已装模组' });
  const current = await postBatches(apiBase, '/version_files', {}, hashes, { signal });

  onProgress({ stage: 'query', done: 1, total: 2, text: '正在查询最新版本' });
  const body = {};
  if (loader && loader !== 'vanilla') body.loaders = [loader];
  if (mcVersion) body.game_versions = [mcVersion];
  const latest = await postBatches(apiBase, '/version_files/update', body, hashes, { signal });

  const items = [];
  const unknown = [];
  const installed = new Set();
  let upToDate = 0;

  for (const f of files) {
    const cur = current[f.sha1];
    if (!cur) {
      unknown.push({ file: f.file, size: f.size, sha1: f.sha1 });
      continue;
    }
    if (cur.project_id) installed.add(cur.project_id);
    const lat = latest[f.sha1];
    if (!lat || lat.id === cur.id) {
      upToDate++;
      continue;
    }
    const file = (lat.files || []).find((x) => x.primary) || (lat.files || [])[0];
    items.push({
      file: f.file,
      sha1: f.sha1,
      size: f.size,
      enabled: f.enabled,
      projectId: cur.project_id,
      currentVersionId: cur.id,
      currentVersionNumber: cur.version_number,
      versionId: lat.id,
      versionNumber: lat.version_number,
      versionName: lat.name,
      versionType: lat.version_type,
      datePublished: lat.date_published,
      changelog: lat.changelog,
      fileName: file ? file.filename : null,
      fileSize: file ? file.size : 0,
      dependencies: (lat.dependencies || [])
        .filter((d) => d.dependency_type === 'required' && d.project_id)
        .map((d) => ({ projectId: d.project_id, versionId: d.version_id || null })),
    });
  }

  const projects = await fetchProjects(apiBase, [...new Set(items.map((i) => i.projectId).filter(Boolean))], { signal });
  for (const it of items) {
    const p = projects[it.projectId];
    it.projectTitle = (p && p.title) || it.file.replace(/\.jar(\.disabled)?$/i, '');
    it.iconUrl = (p && p.icon_url) || null;
  }

  items.sort((a, b) => a.projectTitle.localeCompare(b.projectTitle));
  onProgress({ stage: 'done', done: 1, total: 1, text: '检查完成' });
  return {
    dir,
    total: files.length,
    checked: files.length - unknown.length,
    upToDate,
    items,
    unknown,
    installedProjectIds: [...installed],
  };
}

/**
 * 执行更新：下载新文件，成功后删除旧文件，并补装新版本的必需依赖。
 * selections: [{ file, versionId }]
 */
async function applyUpdates(instanceId, selections, opts = {}) {
  const {
    signal,
    onProgress = () => {},
    apiBase = modrinth.API,
    installedProjectIds = [],
    mcVersion,
    loader,
  } = opts;

  if (!Array.isArray(selections) || !selections.length) throw new Error('没有需要更新的模组');
  const dir = modsDir(instanceId);
  fs.mkdirSync(dir, { recursive: true });

  const known = new Set(installedProjectIds);
  const updated = [];
  const failed = [];
  const depsInstalled = [];
  let done = 0;

  for (const sel of selections) {
    const oldName = path.basename(String((sel && sel.file) || ''));
    if (!oldName || oldName === '.' || oldName === '..' || !/\.jar(\.disabled)?$/i.test(oldName)) {
      failed.push({ file: sel && sel.file, error: '非法文件名' });
      continue;
    }
    const oldPath = path.join(dir, oldName);

    try {
      onProgress({ stage: 'update', done, total: selections.length, text: `更新 ${oldName}` });
      const version = await net.getJson(`${apiBase}/version/${encodeURIComponent(sel.versionId)}`, {
        headers: HEADERS,
        timeout: 30000,
        signal,
      });
      const file = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
      if (!file) throw new Error('该版本没有可下载文件');

      const disabled = oldName.endsWith('.disabled');
      const newName = disabled ? `${file.filename}.disabled` : file.filename;
      const newPath = path.join(dir, newName);

      const sha1 = file.hashes && file.hashes.sha1;
      await net.downloadFile(file.url, newPath, {
        sha1,
        size: file.size,
        urls: [file.url],
        signal,
        retries: 4,
        timeout: 120000,
        force: true,
        resolveFallbacks: () => modrinth.fallbackUrlsForHash(sha1, { signal }),
      });

      // 新文件落盘后再删旧文件（同名时已被覆盖）
      if (path.basename(newPath) !== oldName && fs.existsSync(oldPath)) fs.unlinkSync(oldPath);

      updated.push({
        file: oldName,
        newFile: newName,
        projectId: version.project_id,
        versionNumber: version.version_number,
      });
      if (version.project_id) known.add(version.project_id);

      for (const d of version.dependencies || []) {
        if (d.dependency_type !== 'required' || !d.project_id) continue;
        if (known.has(d.project_id)) continue;
        known.add(d.project_id);
        try {
          const res = await modrinth.installWithDependencies(instanceId, d.project_id, d.version_id || null, {
            signal,
            gameVersion: mcVersion,
            loader,
            withDependencies: true,
            onProgress: (p) => onProgress({ ...p, text: `安装依赖：${p.text || ''}` }),
          });
          depsInstalled.push(...res.map((r) => r.filename));
        } catch (e) {
          if (e && e.aborted) throw e;
          failed.push({ file: `依赖 ${d.project_id}`, error: e.message });
        }
      }
    } catch (e) {
      if (e && e.aborted) throw e;
      failed.push({ file: oldName, error: e.message });
    } finally {
      done++;
    }
  }

  onProgress({ stage: 'update', done: selections.length, total: selections.length, text: '更新完成' });
  return { updated, failed, depsInstalled };
}

module.exports = {
  modsDir,
  listModFiles,
  checkUpdates,
  applyUpdates,
};
