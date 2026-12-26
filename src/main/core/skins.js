'use strict';
/**
 * 皮肤：按玩家名/UUID 查询（mineskin.eu）、本地导入、皮肤库管理与应用。
 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const accounts = require('./accounts');
const { P } = require('./paths');

const BASE = 'https://mineskin.eu';

/** 内置推荐玩家（用于快速浏览皮肤） */
const FEATURED = [
  'Notch', 'jeb_', 'Herobrine', 'Dinnerbone', 'Grumm', 'Creeper', 'Steve', 'Alex',
  'Minecraft', 'Mojang', 'Dream', 'Technoblade', 'Grian', 'Mumbo', 'CaptainSparklez',
];

function validUser(u) {
  return typeof u === 'string' && /^[A-Za-z0-9_]{1,16}$|^[0-9a-fA-F-]{32,36}$/.test(u.trim());
}

async function lookupPlayer(user) {
  if (!validUser(user)) throw new Error('请输入 3-16 位玩家名或 UUID');
  const data = await net.getJson(`${BASE}/profile/${encodeURIComponent(user.trim())}.json`, { timeout: 20000 });
  const skin = data.skin || {};
  const renders = data.renders || {};
  return {
    uuid: data.uuid,
    name: data.name,
    model: data.model || 'classic',
    skinUrl: skin.mojang_url || skin.url || null,
    texture: skin.texture || null,
    cape: data.cape ? (data.cape.url || data.cape) : null,
    renders: {
      avatar: renders.helm || renders.head || `${BASE}/helm/${user}/128.png`,
      body: renders.body || `${BASE}/body/${user}/256.png`,
      iso: renders.isometric || renders.isobody || `${BASE}/isobody/${user}/256.png`,
    },
  };
}

async function lookupHistory(user) {
  if (!validUser(user)) throw new Error('请输入 3-16 位玩家名或 UUID');
  const data = await net.getJson(`${BASE}/history/${encodeURIComponent(user.trim())}.json`, { timeout: 20000 });
  const skins = (data.skins || []).map((s) => ({
    texture: s.texture,
    slim: !!s.slim,
    firstSeen: s.first_seen,
    lastSeen: s.last_seen,
    url: `${BASE}/texture/${s.texture}.png`,
    preview: `${BASE}/isobody/${data.uuid || user}/128.png`,
  }));
  return { uuid: data.uuid, name: data.name, skins };
}

/* ---------------- 本地皮肤库 ---------------- */

function parsePngSize(buf) {
  // PNG IHDR: 8 字节签名 + 4 长度 + 4 "IHDR" + 宽高
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function validateSkinBuffer(buf) {
  const size = parsePngSize(buf);
  if (!size) return '不是有效的 PNG 文件';
  const ok = (size.width === 64 && (size.height === 64 || size.height === 32)) || (size.width === 128 && size.height === 128);
  if (!ok) return `皮肤尺寸需为 64×64、64×32 或 128×128（当前 ${size.width}×${size.height}）`;
  if (buf.length > 2 * 1024 * 1024) return '皮肤文件不能超过 2MB';
  return null;
}

function listSkins() {
  if (!fs.existsSync(P.skins)) return [];
  const out = [];
  for (const name of fs.readdirSync(P.skins)) {
    if (!name.endsWith('.png')) continue;
    const full = path.join(P.skins, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    let size = null;
    try { size = parsePngSize(fs.readFileSync(full)); } catch (e) { /* ignore */ }
    out.push({ file: name, path: full, size: st.size, mtime: st.mtimeMs, width: size && size.width, height: size && size.height });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function saveSkinBuffer(buf, suggestedName = 'skin') {
  const err = validateSkinBuffer(buf);
  if (err) throw new Error(err);
  fs.mkdirSync(P.skins, { recursive: true });
  const safe = suggestedName.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 48) || 'skin';
  const file = `${safe}-${Date.now().toString(36)}.png`;
  fs.writeFileSync(path.join(P.skins, file), buf);
  return file;
}

async function downloadSkin(url, name) {
  const buf = await net.requestBuffer(url, { timeout: 30000, maxBytes: 4 * 1024 * 1024 });
  return saveSkinBuffer(buf, name);
}

function importSkin(srcPath) {
  const buf = fs.readFileSync(srcPath);
  return saveSkinBuffer(buf, path.basename(srcPath, '.png'));
}

function deleteSkin(file) {
  const full = path.join(P.skins, path.basename(file));
  if (fs.existsSync(full)) fs.unlinkSync(full);
  return true;
}

/**
 * 把皮肤应用到账号：
 * - 正版账号：上传到 Mojang 官方接口
 * - 离线/第三方账号：记录到账号上，启动时生成本地皮肤资源包
 */
async function applySkinToAccount(accountId, file, model = 'classic') {
  const list = accounts ? require('./config').getAccounts() : [];
  const acc = list.find((a) => a.id === accountId);
  if (!acc) throw new Error('账号不存在');
  const full = path.join(P.skins, path.basename(file));
  if (!fs.existsSync(full)) throw new Error('皮肤文件不存在');

  if (acc.type === 'microsoft') {
    await accounts.uploadMicrosoftSkin(accountId, full, model);
    return { method: 'upload', message: '已上传到你的正版账号' };
  }

  const config = require('./config');
  config.upsertAccount({ ...acc, skinFile: path.basename(file), skinModel: model }, {});
  return { method: 'local', message: '已设置为该账号的本地皮肤（仅本机可见）' };
}

module.exports = {
  BASE,
  FEATURED,
  lookupPlayer,
  lookupHistory,
  listSkins,
  downloadSkin,
  importSkin,
  deleteSkin,
  applySkinToAccount,
  validateSkinBuffer,
  parsePngSize,
  saveSkinBuffer,
};
