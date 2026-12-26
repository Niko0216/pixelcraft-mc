'use strict';
/**
 * 模组体检：扫描实例 mods 目录，读取 jar 内的元数据，
 * 检测重复模组、缺失前置、加载器不匹配等问题。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { instanceDir } = require('./paths');

/** 这些 id 属于运行环境，不算缺失的前置 */
const PLATFORM_IDS = new Set([
  'minecraft', 'java', 'fabricloader', 'fabric-loader', 'fabric', 'forge', 'neoforge',
  'quilt_loader', 'quilt-loader', 'quilt', 'fml', 'mixin', 'mixinextras', 'minecraftforge',
]);

function readEntry(zip, names) {
  for (const n of names) {
    const e = zip.getEntry(n);
    if (e) {
      try { return e.getData().toString('utf8'); } catch (err) { /* ignore */ }
    }
  }
  return null;
}

/** 极简 TOML 提取：取第一个 mod 块与依赖块 */
function parseForgeToml(text) {
  const mods = [];
  const deps = [];
  const blocks = text.split(/\[\[dependencies\.[^\]]+\]\]/g);
  // mods 块
  const modSection = text.split('[[mods]]')[1] || '';
  const firstModBlock = modSection.split('[[')[0];
  const pick = (src, key) => {
    const m = src.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'm'));
    return m ? m[1] : null;
  };
  if (firstModBlock) {
    mods.push({
      id: pick(firstModBlock, 'modId'),
      name: pick(firstModBlock, 'displayName'),
      version: pick(firstModBlock, 'version'),
    });
  }
  // 依赖块
  const depRe = /\[\[dependencies\.([^\]]+)\]\]([\s\S]*?)(?=\[\[|$)/g;
  let m;
  while ((m = depRe.exec(text)) !== null) {
    const owner = m[1];
    const body = m[2];
    const id = pick(body, 'modId');
    const type = (pick(body, 'type') || 'required').toLowerCase();
    const range = pick(body, 'versionRange');
    if (id) deps.push({ owner, id, type, range });
  }
  void blocks;
  return { mods, deps };
}

function readModMeta(file) {
  let zip;
  try { zip = new AdmZip(file); } catch (e) { return null; }

  const fabricRaw = readEntry(zip, ['fabric.mod.json', 'quilt.mod.json']);
  if (fabricRaw) {
    try {
      const j = JSON.parse(fabricRaw);
      const depends = Object.entries(j.depends || {}).map(([id, range]) => ({
        id,
        type: 'required',
        range: typeof range === 'string' ? range : (Array.isArray(range) ? range.join(' / ') : ''),
      }));
      const breaks = Object.keys(j.breaks || {}).map((id) => ({ id, type: 'incompatible' }));
      return {
        id: j.id || null,
        name: j.name || j.id || null,
        version: j.version || null,
        loader: zip.getEntry('quilt.mod.json') ? 'quilt' : 'fabric',
        depends: [...depends, ...breaks],
      };
    } catch (e) { /* 元数据损坏 */ }
  }

  const forgeRaw = readEntry(zip, ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']);
  if (forgeRaw) {
    const parsed = parseForgeToml(forgeRaw);
    const mod = parsed.mods[0] || {};
    return {
      id: mod.id || null,
      name: mod.name || mod.id || null,
      version: mod.version || null,
      loader: forgeRaw.includes('neoforge') ? 'neoforge' : 'forge',
      depends: parsed.deps.map((d) => ({ id: d.id, type: d.type === 'incompatible' ? 'incompatible' : 'required', range: d.range })),
    };
  }

  return { id: null, name: null, version: null, loader: 'unknown', depends: [] };
}

/**
 * 扫描实例的模组目录。
 * 返回 { mods, issues, loader }
 */
function scanMods(instanceId, instanceLoader = 'vanilla') {
  const dir = path.join(instanceDir(instanceId), 'mods');
  const mods = [];
  const issues = [];

  if (!fs.existsSync(dir)) {
    return { mods, issues, dir, count: 0 };
  }

  for (const name of fs.readdirSync(dir)) {
    if (!/\.jar(\.disabled)?$/i.test(name)) continue;
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (!st.isFile()) continue;

    const enabled = !name.endsWith('.disabled');
    const meta = readModMeta(full) || { id: null, name: null, version: null, loader: 'unknown', depends: [] };
    mods.push({
      file: name,
      path: full,
      size: st.size,
      enabled,
      id: meta.id,
      name: meta.name || name.replace(/\.jar(\.disabled)?$/i, ''),
      version: meta.version,
      loader: meta.loader,
      depends: meta.depends,
    });
  }

  // 1. 重复 mod id
  const byId = new Map();
  for (const m of mods) {
    if (!m.id) continue;
    const key = m.id.toLowerCase();
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(m);
  }
  for (const [id, list] of byId) {
    if (list.length > 1) {
      issues.push({
        level: 'error',
        title: `重复的模组：${list[0].name || id}`,
        detail: `同一个模组 ID「${id}」存在 ${list.length} 个文件：${list.map((x) => x.file).join('、')}。请只保留一个。`,
        files: list.map((x) => x.file),
      });
    }
  }

  // 2. 缺失前置
  const present = new Set([...byId.keys()]);
  for (const m of mods) {
    if (!m.enabled) continue;
    for (const dep of m.depends) {
      if (dep.type !== 'required') continue;
      const id = String(dep.id || '').toLowerCase();
      if (!id || PLATFORM_IDS.has(id)) continue;
      if (present.has(id)) continue;
      issues.push({
        level: 'error',
        title: `缺少前置：${dep.id}`,
        detail: `「${m.name}」需要「${dep.id}」${dep.range ? `（版本要求 ${dep.range}）` : ''}，但没有安装。`,
        files: [m.file],
        missing: dep.id,
      });
    }
  }

  // 3. 加载器不匹配
  const normalized = String(instanceLoader || 'vanilla').toLowerCase();
  if (mods.length && normalized === 'vanilla') {
    issues.push({
      level: 'warn',
      title: '实例没有安装模组加载器',
      detail: `mods 目录里有 ${mods.length} 个模组，但实例是原版，游戏不会加载它们。请用 Fabric / Forge / NeoForge 重新创建实例。`,
      files: [],
    });
  } else if (normalized !== 'vanilla') {
    const mismatched = mods.filter((m) => {
      if (m.loader === 'unknown') return false;
      if (normalized === 'fabric' && m.loader === 'quilt') return false; // quilt 兼容 fabric
      if (normalized === 'quilt' && m.loader === 'fabric') return false;
      return m.loader !== normalized;
    });
    if (mismatched.length) {
      issues.push({
        level: 'error',
        title: `有 ${mismatched.length} 个模组与加载器不匹配`,
        detail: `实例使用 ${normalized}，但这些模组是给别的加载器做的：${mismatched.slice(0, 6).map((m) => m.file).join('、')}${mismatched.length > 6 ? ' 等' : ''}。`,
        files: mismatched.map((m) => m.file),
      });
    }
  }

  // 4. 被禁用的模组仍被依赖
  for (const m of mods) {
    if (!m.enabled) continue;
    for (const dep of m.depends) {
      if (dep.type !== 'required') continue;
      const id = String(dep.id || '').toLowerCase();
      const targets = byId.get(id);
      if (targets && targets.every((t) => !t.enabled)) {
        issues.push({
          level: 'warn',
          title: `依赖已被禁用：${dep.id}`,
          detail: `「${m.name}」需要「${dep.id}」，但它当前处于禁用状态。`,
          files: [m.file, ...targets.map((t) => t.file)],
        });
      }
    }
  }

  return { mods, issues, dir, count: mods.length };
}

module.exports = { scanMods, readModMeta };
