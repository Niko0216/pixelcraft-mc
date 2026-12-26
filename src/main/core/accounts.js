'use strict';
/**
 * 账号体系：离线档案、微软正版（设备码）、第三方 Yggdrasil 皮肤站。
 */
const crypto = require('crypto');
const net = require('./net');
const config = require('./config');

/* ---------------- 离线 ---------------- */

function offlineUuid(name) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30; // version 3
  md5[8] = (md5[8] & 0x3f) | 0x80; // variant
  const hex = md5.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function validateName(name) {
  if (!name || typeof name !== 'string') return '请输入用户名';
  if (name.length < 3 || name.length > 16) return '用户名需为 3-16 个字符';
  if (!/^[A-Za-z0-9_]+$/.test(name)) return '用户名只能包含字母、数字和下划线';
  return null;
}

function addOfflineAccount(name) {
  const err = validateName(name);
  if (err) throw new Error(err);
  const uuid = offlineUuid(name);
  const account = {
    id: `offline:${uuid}`,
    type: 'offline',
    name,
    uuid,
    createdAt: Date.now(),
  };
  config.upsertAccount(account, {});
  return account;
}

/* ---------------- 微软正版 ---------------- */

const MS = {
  authorize: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
  deviceCode: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode',
  token: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
  xbl: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  mcLogin: 'https://api.minecraftservices.com/authentication/login_with_xbox',
  profile: 'https://api.minecraftservices.com/minecraft/profile',
  entitlements: 'https://api.minecraftservices.com/entitlements/mcstore',
  skins: 'https://api.minecraftservices.com/minecraft/profile/skins',
};

const XERR_MAP = {
  2148916227: '该账号已被封禁，无法登录',
  2148916233: '该微软账号没有 Xbox 档案，请先在 xbox.com 创建',
  2148916235: '当前地区不支持 Xbox Live',
  2148916236: '该账号需要完成成人验证',
  2148916237: '该账号需要完成成人验证',
  2148916238: '该账号为儿童账号，需要加入家庭组',
};

/**
 * 内置的 Azure 应用 Client ID。
 * 项目维护者自己注册一次应用后填在这里（或用环境变量 PIXELCRAFT_MS_CLIENT_ID 覆盖），
 * 用户就完全不用碰 Client ID——PCL2 这类启动器就是这么做的。
 * 留空时回退到「设置里填自定义 Client ID」。
 */
const BUILTIN_CLIENT_ID = (process.env.PIXELCRAFT_MS_CLIENT_ID || 'd6da14e1-5e30-4058-9ed5-aa3eed6cafe7').trim();

/** 实际使用的 Client ID：设置里的自定义值优先，其次内置值 */
function getClientId() {
  const s = config.getSettings();
  return (s.msClientId || '').trim() || BUILTIN_CLIENT_ID;
}

/** Client ID 来源，供界面展示 */
function clientIdInfo() {
  const custom = (config.getSettings().msClientId || '').trim();
  return {
    clientId: custom || BUILTIN_CLIENT_ID,
    source: custom ? 'custom' : (BUILTIN_CLIENT_ID ? 'builtin' : 'none'),
    configured: !!(custom || BUILTIN_CLIENT_ID),
  };
}

function requireClientId() {
  const id = getClientId();
  if (!id) {
    const e = new Error('尚未配置 Azure 应用 Client ID');
    e.code = 'NOT_CONFIGURED';
    throw e;
  }
  return id;
}

/** 第一步：申请设备码 */
async function beginMicrosoftLogin() {
  const clientId = requireClientId();
  const data = await net.postForm(MS.deviceCode, {
    client_id: clientId,
    scope: 'XboxLive.signin offline_access',
  });
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: data.interval || 5,
    message: data.message,
  };
}

async function exchangeMicrosoftToken(msToken) {
  // XBL
  const xbl = await net.postJson(MS.xbl, {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  }, { headers: { 'x-xbl-contract-version': '1' } });

  // XSTS
  let xsts;
  try {
    xsts = await net.postJson(MS.xsts, {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.Token] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    }, { headers: { 'x-xbl-contract-version': '1' } });
  } catch (e) {
    let xerr = null;
    try {
      const body = JSON.parse(e.body || '{}');
      xerr = body.XErr;
    } catch (_) { /* ignore */ }
    if (xerr && XERR_MAP[xerr]) throw new Error(XERR_MAP[xerr]);
    throw new Error(`Xbox 授权失败: ${e.message}`);
  }

  const uhs = xsts.DisplayClaims && xsts.DisplayClaims.xui && xsts.DisplayClaims.xui[0] && xsts.DisplayClaims.xui[0].uhs;
  const mc = await net.postJson(MS.mcLogin, {
    identityToken: `XBL3.0 x=${uhs};${xsts.Token}`,
  });

  return { accessToken: mc.access_token, expiresIn: mc.expires_in };
}

async function fetchMinecraftProfile(accessToken) {
  const res = await net.requestRaw(MS.profile, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  const chunks = [];
  const text = await new Promise((resolve, reject) => {
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
  if (res.statusCode === 404) {
    const e = new Error('该微软账号没有 Minecraft 档案（未购买游戏或未创建角色）');
    e.code = 'NO_PROFILE';
    throw e;
  }
  if (res.statusCode >= 400) throw new Error(`获取档案失败: HTTP ${res.statusCode} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/** 拿到微软令牌后的统一收尾：换 Xbox/Minecraft 令牌 → 拉档案 → 存账号 */
async function finishMicrosoftLogin(token, fallbackRefreshToken = null) {
  const mc = await exchangeMicrosoftToken(token.access_token);
  const profile = await fetchMinecraftProfile(mc.accessToken);
  const uuid = profile.id.replace(/-/g, '');
  const account = {
    id: `ms:${uuid}`,
    type: 'microsoft',
    name: profile.name,
    uuid: `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-${uuid.slice(12, 16)}-${uuid.slice(16, 20)}-${uuid.slice(20)}`,
    skinUrl: (profile.skins && profile.skins[0] && profile.skins[0].url) || null,
    skinModel: (profile.skins && profile.skins[0] && profile.skins[0].model) || 'classic',
    createdAt: Date.now(),
  };
  config.upsertAccount(account, {
    msAccessToken: token.access_token,
    msRefreshToken: token.refresh_token || fallbackRefreshToken,
    mcAccessToken: mc.accessToken,
    mcExpiresAt: String(Date.now() + (mc.expiresIn || 86400) * 1000),
  });
  return account;
}

/**
 * 网页登录（授权码 + 本地回调）：打开系统浏览器到微软登录页，
 * 登录并同意后浏览器跳回 http://localhost:<端口>/，启动器拿到 code 换令牌。
 * 不需要用户复制任何代码；应用需开启「允许公共客户端流」并注册重定向 URI http://localhost
 * （微软对回环地址允许端口可变，但路径必须一致，所以这里用根路径）。
 * opts: { openUrl, onProgress, signal, timeoutMs }
 */
async function loginWithBrowser(opts = {}) {
  const { openUrl, onProgress = () => {}, signal, timeoutMs = 300000 } = opts;
  const clientId = requireClientId();
  const http = require('http');

  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const redirect = `http://localhost:${server.address().port}/`;
  const authorizeUrl = `${MS.authorize}?${new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    scope: 'XboxLive.signin offline_access',
    prompt: 'select_account',
    response_mode: 'query',
  }).toString()}`;

  const closeServer = () => {
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (e) { /* ignore */ }
    try { server.close(); } catch (e) { /* ignore */ }
  };

  const codePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      closeServer();
      reject(new Error('等待网页授权超时，请重试或改用设备码登录'));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      closeServer();
      reject(new Error('登录已取消'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    server.on('request', (req, res) => {
      const u = new URL(req.url, redirect);
      const code = u.searchParams.get('code');
      const err = u.searchParams.get('error_description') || u.searchParams.get('error');
      // 浏览器会自动请求 /favicon.ico 之类的无关路径：直接忽略，别把登录判失败
      if (!code && !err) {
        res.writeHead(404);
        res.end();
        return;
      }
      const ok = !!code;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ok
        ? '<!doctype html><meta charset="utf-8"><title>登录完成</title><body style="font-family:system-ui;padding:40px"><h2>登录完成</h2><p>可以关闭这个页面，回到启动器继续。</p></body>'
        : '<!doctype html><meta charset="utf-8"><title>登录失败</title><body style="font-family:system-ui;padding:40px"><h2>登录失败</h2><p>请回到启动器重试，或改用设备码登录。</p></body>');
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      closeServer();
      if (ok) resolve(code);
      else reject(new Error(`微软授权失败：${err}`));
    });
  });

  // 先挂一个空 catch：回调可能在 await 之前就 reject，避免未处理的 Promise 拒绝
  codePromise.catch(() => {});

  onProgress({ stage: 'browser', done: 0, total: 1, text: '等待浏览器完成登录' });
  try {
    await openUrl(authorizeUrl);
  } catch (e) {
    closeServer();
    throw new Error('无法打开浏览器，请改用设备码登录');
  }

  const code = await codePromise;
  onProgress({ stage: 'token', done: 0, total: 1, text: '正在换取令牌' });
  const token = await net.postForm(MS.token, {
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    redirect_uri: redirect,
    scope: 'XboxLive.signin offline_access',
  });
  onProgress({ stage: 'profile', done: 0, total: 1, text: '正在获取游戏档案' });
  return finishMicrosoftLogin(token);
}

/** 轮询设备码直到完成 */
async function pollMicrosoftLogin(deviceCode, intervalSec, expiresIn, onTick = () => {}) {
  const clientId = requireClientId();
  const deadline = Date.now() + (expiresIn || 900) * 1000;
  let interval = Math.max(3, intervalSec || 5) * 1000;
  let slowDownCount = 0;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    try {
      const token = await net.postForm(MS.token, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: clientId,
        device_code: deviceCode,
      });
      return await finishMicrosoftLogin(token);
    } catch (e) {
      let code = null;
      try { code = JSON.parse(e.body || '{}').error; } catch (_) { /* ignore */ }
      if (code === 'authorization_pending') {
        onTick({ status: 'pending' });
        continue;
      }
      if (code === 'slow_down') {
        interval += 5000;
        slowDownCount++;
        if (slowDownCount > 10) throw new Error('授权轮询过于频繁，请重试');
        continue;
      }
      if (code === 'authorization_declined') throw new Error('你拒绝了授权');
      if (code === 'expired_token') throw new Error('设备码已过期，请重新发起登录');
      throw e;
    }
  }
  throw new Error('登录超时，请重试');
}

/** 刷新正版令牌 */
async function refreshMicrosoftAccount(accountId) {
  const secrets = config.getAccountSecrets(accountId);
  if (!secrets.msRefreshToken) throw new Error('缺少刷新令牌，请重新登录');
  const clientId = requireClientId();
  const token = await net.postForm(MS.token, {
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: secrets.msRefreshToken,
    scope: 'XboxLive.signin offline_access',
  });
  return finishMicrosoftLogin(token, secrets.msRefreshToken);
}

/* ---------------- 第三方 Yggdrasil ---------------- */

const SKIN_SITES = [
  { name: 'LittleSkin', url: 'https://littleskin.cn/api/yggdrasil', home: 'https://littleskin.cn' },
  { name: 'Ely.by', url: 'https://authserver.ely.by/api/yggdrasil', home: 'https://ely.by' },
];

function normalizeYggRoot(url) {
  let u = (url || '').trim().replace(/\/$/, '');
  if (!u) throw new Error('请输入皮肤站 API 地址');
  return u;
}

async function yggAuthenticate(apiRoot, username, password) {
  const root = normalizeYggRoot(apiRoot);
  const clientToken = crypto.randomUUID();
  const data = await net.postJson(`${root}/authserver/authenticate`, {
    // Yggdrasil 规范要求 agent 是对象；LittleSkin 等站点缺了会直接 400「agent must be an object」
    agent: { name: 'Minecraft', version: 1 },
    username,
    password,
    clientToken,
    requestUser: true,
  });
  const profile = data.selectedProfile || (data.availableProfiles && data.availableProfiles[0]);
  if (!profile) throw new Error('该账号没有可用的角色');
  const rawId = profile.id.replace(/-/g, '');
  const account = {
    id: `ygg:${root}:${rawId}`,
    type: 'yggdrasil',
    name: profile.name,
    uuid: `${rawId.slice(0, 8)}-${rawId.slice(8, 12)}-${rawId.slice(12, 16)}-${rawId.slice(16, 20)}-${rawId.slice(20)}`,
    apiRoot: root,
    createdAt: Date.now(),
  };
  config.upsertAccount(account, {
    accessToken: data.accessToken,
    clientToken: data.clientToken || clientToken,
  });
  return account;
}

async function yggRefresh(accountId) {
  const accounts = config.getAccounts();
  const acc = accounts.find((a) => a.id === accountId);
  if (!acc || acc.type !== 'yggdrasil') throw new Error('账号类型不匹配');
  const secrets = config.getAccountSecrets(accountId);
  if (!secrets.accessToken) throw new Error('缺少令牌，请重新登录');
  const data = await net.postJson(`${acc.apiRoot}/authserver/refresh`, {
    accessToken: secrets.accessToken,
    clientToken: secrets.clientToken,
    selectedProfile: { id: acc.uuid.replace(/-/g, ''), name: acc.name },
  });
  const profile = data.selectedProfile;
  const updated = { ...acc };
  if (profile && profile.name) updated.name = profile.name;
  config.upsertAccount(updated, {
    accessToken: data.accessToken,
    clientToken: data.clientToken || secrets.clientToken,
  });
  return updated;
}

async function yggProfileSkin(apiRoot, uuid) {
  const root = normalizeYggRoot(apiRoot);
  const raw = uuid.replace(/-/g, '');
  try {
    const data = await net.getJson(`${root}/sessionserver/session/minecraft/profile/${raw}`, { timeout: 15000 });
    const prop = (data.properties || []).find((p) => p.name === 'textures');
    if (!prop) return null;
    const tex = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'));
    return {
      skin: tex.textures && tex.textures.SKIN ? tex.textures.SKIN.url : null,
      model: tex.textures && tex.textures.SKIN && tex.textures.SKIN.metadata ? tex.textures.SKIN.metadata.model : 'classic',
      cape: tex.textures && tex.textures.CAPE ? tex.textures.CAPE.url : null,
    };
  } catch (e) {
    return null;
  }
}

/* ---------------- 启动用令牌解析 ---------------- */

/**
 * 返回启动所需的账号信息；正版账号会在令牌过期时自动刷新。
 */
async function resolveForLaunch(accountId) {
  const accounts = config.getAccounts();
  const acc = accounts.find((a) => a.id === accountId);
  if (!acc) throw new Error('请先选择账号');

  if (acc.type === 'offline') {
    return {
      name: acc.name,
      uuid: acc.uuid,
      accessToken: '0',
      userType: 'legacy',
      xuid: '',
      clientId: '',
      type: 'offline',
    };
  }

  if (acc.type === 'microsoft') {
    let secrets = config.getAccountSecrets(accountId);
    const expiresAt = Number(secrets.mcExpiresAt || 0);
    if (!secrets.mcAccessToken || Date.now() > expiresAt - 60000) {
      const refreshed = await refreshMicrosoftAccount(accountId);
      secrets = config.getAccountSecrets(refreshed.id);
      return {
        name: refreshed.name,
        uuid: refreshed.uuid,
        accessToken: secrets.mcAccessToken,
        userType: 'msa',
        xuid: '',
        clientId: '',
        type: 'microsoft',
      };
    }
    return {
      name: acc.name,
      uuid: acc.uuid,
      accessToken: secrets.mcAccessToken,
      userType: 'msa',
      xuid: '',
      clientId: '',
      type: 'microsoft',
    };
  }

  if (acc.type === 'yggdrasil') {
    let secrets = config.getAccountSecrets(accountId);
    let name = acc.name;
    try {
      const refreshed = await yggRefresh(accountId);
      secrets = config.getAccountSecrets(accountId);
      name = refreshed.name;
    } catch (e) {
      if (!secrets.accessToken) throw new Error('皮肤站登录已失效，请重新登录');
    }
    return {
      name,
      uuid: acc.uuid,
      accessToken: secrets.accessToken,
      userType: 'mojang',
      xuid: '',
      clientId: '',
      type: 'yggdrasil',
      apiRoot: acc.apiRoot,
    };
  }

  throw new Error('未知账号类型');
}

/* ---------------- 正版皮肤上传 ---------------- */

async function uploadMicrosoftSkin(accountId, filePath, model = 'classic') {
  const token = await ensureMicrosoftToken(accountId);
  const fs = require('fs');
  const buf = fs.readFileSync(filePath);
  const boundary = `----PixelCraft${crypto.randomBytes(12).toString('hex')}`;
  const parts = [];
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="variant"\r\n\r\n${model === 'slim' ? 'slim' : 'classic'}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="skin.png"\r\nContent-Type: image/png\r\n\r\n`));
  parts.push(buf);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  const body = Buffer.concat(parts);

  const res = await net.requestRaw(MS.skins, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': body.length,
    },
    timeout: 30000,
  });
  const chunks = [];
  const text = await new Promise((resolve, reject) => {
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
    res.write(body);
    res.end();
  });
  if (res.statusCode >= 400) throw new Error(`上传皮肤失败: HTTP ${res.statusCode} ${text.slice(0, 200)}`);
  return true;
}

/* ---------------- 皮肤管理 ---------------- */

const MS_SERVICES = 'https://api.minecraftservices.com';

/** 取有效的 Minecraft 令牌（过期自动刷新） */
async function ensureMicrosoftToken(accountId) {
  let secrets = config.getAccountSecrets(accountId);
  const expiresAt = Number(secrets.mcExpiresAt || 0);
  if (!secrets.mcAccessToken || Date.now() > expiresAt - 60000) {
    await refreshMicrosoftAccount(accountId);
    secrets = config.getAccountSecrets(accountId);
  }
  if (!secrets.mcAccessToken) throw new Error('请先登录正版账号');
  return secrets.mcAccessToken;
}

/** 调 Minecraft 服务接口（自动带令牌、读 JSON） */
async function microsoftJson(accountId, method, urlPath, body) {
  const token = await ensureMicrosoftToken(accountId);
  const payload = body ? Buffer.from(JSON.stringify(body)) : null;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = payload.length;
  }
  const res = await net.requestRaw(`${MS_SERVICES}${urlPath}`, { method, headers, timeout: 25000 });
  const chunks = [];
  const text = await new Promise((resolve, reject) => {
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
    if (payload) res.write(payload);
    res.end();
  });
  if (res.statusCode >= 400) throw new Error(`操作失败: HTTP ${res.statusCode} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** 正版档案：当前皮肤 + 全部披风 */
async function microsoftProfile(accountId) {
  const data = await microsoftJson(accountId, 'GET', '/minecraft/profile');
  return {
    name: data.name,
    skins: (data.skins || []).map((s) => ({ id: s.id, state: s.state, url: s.url, variant: s.variant || 'classic' })),
    capes: (data.capes || []).map((c) => ({ id: c.id, state: c.state, url: c.url, alias: c.alias || '' })),
  };
}

const setMicrosoftCape = (accountId, capeId) => microsoftJson(accountId, 'PUT', '/minecraft/profile/capes/active', { capeId });
const clearMicrosoftCape = (accountId) => microsoftJson(accountId, 'DELETE', '/minecraft/profile/capes/active');
const resetMicrosoftSkin = (accountId) => microsoftJson(accountId, 'DELETE', '/minecraft/profile/skins/active');

/** 皮肤站站点根地址（去掉 /api/yggdrasil） */
function yggSiteOrigin(apiRoot) {
  const u = new URL(normalizeYggRoot(apiRoot));
  u.pathname = u.pathname.replace(/\/api\/yggdrasil\/?$/, '').replace(/\/$/, '');
  u.search = '';
  return u.toString().replace(/\/$/, '');
}

function normalizeSiteSkins(data) {
  const arr = Array.isArray(data) ? data : (data && (data.skins || data.data || data.items || data.list));
  if (!Array.isArray(arr)) return null;
  const out = arr.map((s) => ({
    id: s.id ?? s.skin_id ?? s.skinId ?? null,
    name: s.name || s.nickname || s.title || '',
    url: s.url || s.skin_url || s.texture || s.src || null,
  })).filter((s) => s.id !== null || s.url);
  return out.length ? out : null;
}

/**
 * 皮肤站站内皮肤列表。
 * authlib-injector 标准协议没有皮肤管理接口，这里尝试站点自带的接口（LittleSkin 之类），
 * 读不到就返回 supported:false，界面提示去网站操作。
 */
async function yggSiteSkins(accountId) {
  const acc = config.getAccounts().find((a) => a.id === accountId);
  if (!acc || acc.type !== 'yggdrasil') throw new Error('账号类型不匹配');
  const secrets = config.getAccountSecrets(accountId);
  if (!secrets.accessToken) throw new Error('缺少令牌，请重新登录');
  const origin = yggSiteOrigin(acc.apiRoot);
  const headers = { Authorization: `Bearer ${secrets.accessToken}`, Accept: 'application/json' };
  const tried = [];
  for (const p of ['/api/user/skins', '/api/skins', '/api/user/skin']) {
    const url = origin + p;
    tried.push(url);
    try {
      const data = await net.getJson(url, { headers, timeout: 15000 });
      const list = normalizeSiteSkins(data);
      if (list) return { supported: true, endpoint: url, origin, skins: list };
    } catch (e) { /* 试下一个 */ }
  }
  return { supported: false, endpoint: null, origin, skins: [], tried };
}

/** 尝试把站内某个皮肤设为当前（专有接口，能否成功取决于站点） */
async function yggSiteApplySkin(accountId, skinId, endpoint) {
  const acc = config.getAccounts().find((a) => a.id === accountId);
  if (!acc || acc.type !== 'yggdrasil') throw new Error('账号类型不匹配');
  const secrets = config.getAccountSecrets(accountId);
  const url = endpoint || `${yggSiteOrigin(acc.apiRoot)}/api/user/skin`;
  const payload = Buffer.from(JSON.stringify({ skin_id: skinId, id: skinId }));
  const res = await net.requestRaw(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${secrets.accessToken}`,
      'Content-Type': 'application/json',
      'Content-Length': payload.length,
      Accept: 'application/json',
    },
    timeout: 20000,
  });
  const chunks = [];
  const text = await new Promise((resolve, reject) => {
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
    res.write(payload);
    res.end();
  });
  if (res.statusCode >= 400) {
    throw new Error(`该皮肤站不支持在启动器内切换皮肤（HTTP ${res.statusCode}），请到网站操作`);
  }
  return true;
}

/** 账号的皮肤信息（三种账号统一格式，给界面用） */
async function skinInfo(accountId) {
  const acc = config.getAccounts().find((a) => a.id === accountId);
  if (!acc) throw new Error('账号不存在');

  if (acc.type === 'microsoft') {
    const profile = await microsoftProfile(accountId);
    const active = profile.skins.find((s) => s.state === 'ACTIVE') || profile.skins[0] || null;
    const cape = profile.capes.find((c) => c.state === 'ACTIVE') || null;
    return {
      type: 'microsoft',
      name: profile.name,
      skin: active ? { url: active.url, model: active.variant } : null,
      capes: profile.capes,
      activeCapeId: cape ? cape.id : null,
    };
  }

  if (acc.type === 'yggdrasil') {
    const cur = await yggProfileSkin(acc.apiRoot, acc.uuid);
    return {
      type: 'yggdrasil',
      name: acc.name,
      skin: cur && cur.skin ? { url: cur.skin, model: cur.model } : null,
      cape: cur ? cur.cape : null,
      origin: yggSiteOrigin(acc.apiRoot),
    };
  }

  return {
    type: 'offline',
    name: acc.name,
    skinFile: acc.skinFile || null,
    skinModel: acc.skinModel || 'classic',
  };
}

module.exports = {
  SKIN_SITES,
  offlineUuid,
  validateName,
  addOfflineAccount,
  beginMicrosoftLogin,
  pollMicrosoftLogin,
  loginWithBrowser,
  clientIdInfo,
  refreshMicrosoftAccount,
  yggAuthenticate,
  yggRefresh,
  yggProfileSkin,
  resolveForLaunch,
  uploadMicrosoftSkin,
  getClientId,
  normalizeYggRoot,
  ensureMicrosoftToken,
  microsoftProfile,
  setMicrosoftCape,
  clearMicrosoftCape,
  resetMicrosoftSkin,
  yggSiteOrigin,
  yggSiteSkins,
  yggSiteApplySkin,
  skinInfo,
};
