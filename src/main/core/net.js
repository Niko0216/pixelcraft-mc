'use strict';
/**
 * 网络层：统一封装 HTTP 请求、镜像回退、断点续传、失败重试、并发下载与 SHA1 校验。
 *
 * 稳定性要点：
 * - 连接复用：直连与代理都使用 keep-alive 连接池，避免每个文件都重新握手
 * - 动态选源：候选地址在每次尝试前重新排序（健康度 + 实测速度），坏源不会在整批任务里被反复优先尝试
 * - 真实节点统计：重定向后的最终节点同样计入健康度，坏节点会被冷却
 * - 单主机限流：同一主机同时下载数有上限，429/503 会让该主机整体暂停，避免越下越慢
 * - 错误分类：4xx（除 408/425/429）视为该地址不可用，立刻换源而不是空等退避
 * - 停滞检测：一段时间没有任何数据就中断重试，而不是等到整体超时
 * - 流式校验：下载的同时计算 SHA1，省掉一次整文件回读
 */
const https = require('https');
const http = require('http');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { URL } = require('url');

const UA = 'PixelCraft-mc-Launcher/1.4 (Minecraft Java Launcher)';

/* ---------------- 代理支持 ---------------- */

let proxySetting = '';

function setProxy(url) {
  const next = String(url || '').trim();
  if (next === proxySetting) return;
  proxySetting = next;
  resetAgents();
}

function getProxy() {
  if (proxySetting) return proxySetting;
  return process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
}

/** 本机与内网地址不走代理；同时遵循 NO_PROXY 环境变量 */
function shouldUseProxy(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return false;
  if (host.endsWith('.local') || host.endsWith('.lan')) return false;
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  if (noProxy) {
    const rules = noProxy.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const rule of rules) {
      if (rule === '*') return false;
      const bare = rule.replace(/^\./, '');
      if (host === bare || host.endsWith(`.${bare}`)) return false;
    }
  }
  return true;
}

function parseProxy(raw) {
  if (!raw) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
    return {
      hostname: u.hostname,
      port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
      auth: u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password || '')}` : null,
      secure: u.protocol === 'https:',
    };
  } catch (e) {
    return null;
  }
}

/** 通过 HTTP 代理建立到目标的隧道（CONNECT） */
function connectViaProxy(targetHost, targetPort, proxy, cb) {
  const req = http.request({
    host: proxy.hostname,
    port: proxy.port,
    method: 'CONNECT',
    path: `${targetHost}:${targetPort}`,
    headers: proxy.auth ? { 'Proxy-Authorization': `Basic ${Buffer.from(proxy.auth).toString('base64')}` } : {},
    timeout: 20000,
  });
  req.on('connect', (res, socket) => {
    if (res.statusCode !== 200) {
      socket.destroy();
      return cb(new Error(`代理连接失败：HTTP ${res.statusCode}`));
    }
    cb(null, socket);
  });
  req.on('timeout', () => { req.destroy(new Error('代理连接超时')); });
  req.on('error', cb);
  req.end();
}

/* ---------------- 连接池 ---------------- */

const AGENT_OPTIONS = {
  keepAlive: true,
  keepAliveMsecs: 20000,
  maxSockets: 64,
  maxFreeSockets: 24,
  scheduling: 'lifo',
};

class HttpProxyAgent extends http.Agent {
  constructor(proxy) {
    super({ ...AGENT_OPTIONS });
    this.proxy = proxy;
  }

  createConnection(options, cb) {
    connectViaProxy(options.host, options.port || 80, this.proxy, cb);
  }
}

class HttpsProxyAgent extends https.Agent {
  constructor(proxy) {
    super({ ...AGENT_OPTIONS });
    this.proxy = proxy;
  }

  createConnection(options, cb) {
    connectViaProxy(options.host, options.port || 443, this.proxy, (err, socket) => {
      if (err) return cb(err);
      const tlsSocket = tls.connect({ socket, servername: options.servername || options.host });
      tlsSocket.once('secureConnect', () => cb(null, tlsSocket));
      tlsSocket.once('error', (e) => cb(e));
    });
  }
}

let directAgents = null;
const proxyAgents = new Map();

function getAgent(isHttp, proxy) {
  if (!proxy) {
    if (!directAgents) {
      directAgents = {
        http: new http.Agent({ ...AGENT_OPTIONS }),
        https: new https.Agent({ ...AGENT_OPTIONS }),
      };
    }
    return isHttp ? directAgents.http : directAgents.https;
  }
  const key = `${proxy.hostname}:${proxy.port}:${proxy.auth || ''}:${proxy.secure ? 1 : 0}`;
  let pair = proxyAgents.get(key);
  if (!pair) {
    pair = { http: new HttpProxyAgent(proxy), https: new HttpsProxyAgent(proxy) };
    proxyAgents.set(key, pair);
  }
  return isHttp ? pair.http : pair.https;
}

/** 代理设置变化时释放旧连接 */
function resetAgents() {
  if (directAgents) {
    try { directAgents.http.destroy(); directAgents.https.destroy(); } catch (e) { /* ignore */ }
    directAgents = null;
  }
  for (const pair of proxyAgents.values()) {
    try { pair.http.destroy(); pair.https.destroy(); } catch (e) { /* ignore */ }
  }
  proxyAgents.clear();
}

/* ---------------- 主机健康度 ---------------- */

const hostStats = new Map();

function hostOf(urlStr) {
  try { return new URL(urlStr).host; } catch (e) { return ''; }
}

function statOf(host) {
  let s = hostStats.get(host);
  if (!s) {
    s = { ok: 0, fail: 0, failStreak: 0, cooldownUntil: 0, pauseUntil: 0, emaMs: 0, emaSpeed: 0, lastFailAt: 0 };
    hostStats.set(host, s);
  }
  return s;
}

function applySuccess(host, ms, bytes) {
  if (!host) return;
  const s = statOf(host);
  s.ok++;
  s.failStreak = 0;
  s.cooldownUntil = 0;
  if (ms && ms > 0) {
    s.emaMs = s.emaMs ? s.emaMs * 0.7 + ms * 0.3 : ms;
    if (bytes && bytes > 0) {
      const speed = (bytes / ms) * 1000;
      s.emaSpeed = s.emaSpeed ? s.emaSpeed * 0.7 + speed * 0.3 : speed;
    }
  }
}

/** 记录成功：原始主机与重定向后的最终节点都算成功 */
function noteSuccess(urlStr, ms, bytes, finalUrl) {
  const host = hostOf(urlStr);
  applySuccess(host, ms, bytes);
  const finalHost = finalUrl ? hostOf(finalUrl) : '';
  if (finalHost && finalHost !== host) applySuccess(finalHost, ms, bytes);
}

function applyFailure(host, fatal) {
  if (!host) return;
  const s = statOf(host);
  s.fail++;
  s.lastFailAt = Date.now();
  if (fatal) return;
  s.failStreak++;
  if (s.failStreak >= 3) {
    s.cooldownUntil = Date.now() + Math.min(120000, 10000 * s.failStreak);
  }
}

/**
 * 记录失败。finalUrl 为重定向后的真实节点：
 * 原始主机与真实节点都会记账，坏节点被冷却后，同批任务会自动改走其它源。
 */
function noteFailure(urlStr, fatal, finalUrl) {
  const host = hostOf(urlStr);
  applyFailure(host, fatal);
  const finalHost = finalUrl ? hostOf(finalUrl) : '';
  if (finalHost && finalHost !== host) applyFailure(finalHost, fatal);
}

/** 被限流（429/503）：该主机整体暂停一段时间 */
function noteRateLimit(urlStr, waitMs) {
  const host = hostOf(urlStr);
  if (!host) return;
  const s = statOf(host);
  s.pauseUntil = Math.max(s.pauseUntil, Date.now() + Math.max(1000, waitMs || 0));
}

function isCooling(urlStr) {
  const host = hostOf(urlStr);
  if (!host) return false;
  const s = hostStats.get(host);
  if (!s) return false;
  const now = Date.now();
  return s.cooldownUntil > now || s.pauseUntil > now;
}

/**
 * 候选地址排序：
 * 1. 冷却/被限流的主机排后
 * 2. 自动模式下按实测速度降序（没有数据的保持原有优先级）
 * 3. 其余保持原有顺序
 */
function orderUrls(list) {
  const seen = new Set();
  const uniq = [];
  for (const u of list) {
    if (u && !seen.has(u)) { seen.add(u); uniq.push(u); }
  }
  const now = Date.now();
  const items = uniq.map((u, i) => {
    const s = hostStats.get(hostOf(u));
    const cooling = s && (s.cooldownUntil > now || s.pauseUntil > now) ? 1 : 0;
    const speed = s && s.emaSpeed ? s.emaSpeed : 0;
    return { u, i, cooling, speed };
  });
  items.sort((a, b) => {
    if (a.cooling !== b.cooling) return a.cooling - b.cooling;
    if (speedRanking && a.speed !== b.speed) return b.speed - a.speed;
    return a.i - b.i;
  });
  return items.map((x) => x.u);
}

/* ---------------- 单主机限流 ---------------- */

const gates = new Map();
let hostLimit = 8;

function setHostLimit(n) {
  const v = Number(n);
  if (v > 0) hostLimit = Math.max(1, Math.min(64, Math.floor(v)));
}

function gateOf(host) {
  let g = gates.get(host);
  if (!g) {
    g = { active: 0, queue: [] };
    gates.set(host, g);
  }
  return g;
}

function pumpGate(g) {
  while (g.queue.length) {
    const before = g.active;
    const head = g.queue[0];
    head.grant();
    if (g.active === before && g.queue[0] === head) break;
  }
}

/** 取得某个主机的下载许可，返回释放函数 */
function acquireHost(host, signal) {
  if (!host) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    const g = gateOf(host);
    let settled = false;
    let timer = null;
    let released = false;

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
      const idx = g.queue.indexOf(entry);
      if (idx >= 0) g.queue.splice(idx, 1);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new AbortedError());
    };
    const release = () => {
      if (released) return;
      released = true;
      g.active = Math.max(0, g.active - 1);
      pumpGate(g);
    };
    const entry = {
      grant: () => {
        if (settled) return;
        const s = hostStats.get(host);
        const wait = s && s.pauseUntil > Date.now() ? s.pauseUntil - Date.now() : 0;
        if (wait > 0) {
          timer = setTimeout(entry.grant, Math.min(wait, 2000));
          return;
        }
        if (g.active >= hostLimit) return;
        settled = true;
        cleanup();
        g.active++;
        resolve(release);
      },
    };

    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    g.queue.push(entry);
    entry.grant();
  });
}

/* ---------------- 下载源 ---------------- */

/** 下载源定义：official 官方，bmclapi 国内镜像 */
const MIRRORS = {
  official: {
    name: '官方源',
    // 官方同时保留新旧域名，坏一个还能走另一个
    manifest: [
      'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
    ],
    versionJson: (u) => [u, u.replace('https://piston-meta.mojang.com', 'https://launchermeta.mojang.com')],
    client: (u) => u,
    asset: (hash) => `https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`,
    assetIndex: (u) => u,
    library: (u) => u,
    runtimeManifest: 'https://piston-meta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json',
    runtimeFile: (u) => u,
  },
  bmclapi: {
    name: 'BMCLAPI 镜像',
    manifest: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    versionJson: (u) => u.replace('https://piston-meta.mojang.com', 'https://bmclapi2.bangbang93.com'),
    client: (u) => u.replace('https://piston-data.mojang.com', 'https://bmclapi2.bangbang93.com'),
    asset: (hash) => `https://bmclapi2.bangbang93.com/objects/${hash.slice(0, 2)}/${hash}`,
    assetIndex: (u) => u.replace('https://piston-meta.mojang.com', 'https://bmclapi2.bangbang93.com'),
    library: (u) => u.replace('https://libraries.minecraft.net', 'https://bmclapi2.bangbang93.com/maven'),
    runtimeManifest: 'https://bmclapi2.bangbang93.com/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json',
    runtimeFile: (u) => u.replace('https://piston-data.mojang.com', 'https://bmclapi2.bangbang93.com'),
  },
};

/** auto：按实测速度与健康度自动排序；否则固定「当前源优先、其余兜底」 */
let currentMirror = 'auto';
let speedRanking = true;
/** 自动回退：当前源失败时是否尝试另一个源 */
let autoFallback = true;

function setMirror(name) {
  if (name === 'auto' || MIRRORS[name]) {
    currentMirror = name;
    speedRanking = name === 'auto';
  }
}
function getMirror() {
  return MIRRORS[currentMirror] || MIRRORS.official;
}
function mirrorName() {
  return currentMirror;
}
function setAutoFallback(v) {
  autoFallback = !!v;
}
function getAutoFallback() {
  return autoFallback;
}

function mirrorKeys() {
  const all = Object.keys(MIRRORS);
  if (currentMirror === 'auto') return all;
  return [currentMirror, ...all.filter((k) => k !== currentMirror)];
}

/**
 * 生成候选 URL 列表。
 * kind 为 MIRRORS 中的方法名（manifest / versionJson / client / asset / assetIndex / library / runtimeFile）。
 */
function urlsFor(kind, value) {
  const list = [];
  for (const key of mirrorKeys()) {
    const entry = MIRRORS[key][kind];
    if (entry === undefined || entry === null) continue;
    let u;
    try { u = typeof entry === 'function' ? entry(value) : entry; } catch (e) { continue; }
    // 一个源可以给出多个候选地址（例如官方的新旧域名）
    for (const one of Array.isArray(u) ? u : [u]) {
      if (one && !list.includes(one)) list.push(one);
    }
  }
  // 自动模式始终保留全部候选（靠排序选最快）；固定模式才受「自动回退」开关约束
  const limited = autoFallback || currentMirror === 'auto' ? list : list.slice(0, 1);
  return orderUrls(limited);
}

/* ---------------- 基础工具 ---------------- */

class AbortedError extends Error {
  constructor(message = '操作已取消') {
    super(message);
    this.name = 'AbortedError';
    this.aborted = true;
  }
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw new AbortedError();
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new AbortedError());
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(t);
      reject(new AbortedError());
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 指数退避 + 抖动 */
function backoffMs(attempt) {
  const base = Math.min(5000, 300 * Math.pow(2, Math.max(0, attempt - 1)));
  return base + Math.floor(Math.random() * 300);
}

/** 这些状态码换源重试也没用，属于「该地址不可用」 */
function isFatalStatus(code) {
  return code >= 400 && code < 500 && ![408, 425, 429].includes(code);
}

function httpError(code, urlStr, body) {
  const text = body === undefined || body === null ? '' : String(body);
  const err = new Error(`HTTP ${code}${text ? `: ${text.slice(0, 200)}` : ''}`);
  err.status = code;
  err.body = text;
  err.fatal = isFatalStatus(code);
  err.url = urlStr;
  return err;
}

/** 通用重试包装：致命错误（该地址不可用）不重试 */
async function withRetry(fn, opts = {}) {
  const { retries = 3, signal } = opts;
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    throwIfAborted(signal);
    try {
      return await fn(attempt);
    } catch (e) {
      if (e && e.aborted) throw e;
      lastErr = e;
      if (e && e.fatal) break;
      if (attempt < retries) await sleep(backoffMs(attempt), signal);
    }
  }
  throw lastErr;
}

/* ---------------- 请求 ---------------- */

function requestRaw(urlStr, opts = {}) {
  const { method = 'GET', headers = {}, timeout = 30000, maxRedirects = 8, signal, body = null } = opts;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new AbortedError());
    let redirects = 0;
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    const attempt = (u, m, b, hdrs) => {
      let parsed;
      try { parsed = new URL(u); } catch (e) { return fail(new Error(`无效 URL: ${u}`)); }
      const isHttp = parsed.protocol === 'http:';
      const lib = isHttp ? http : https;
      const port = parsed.port || (isHttp ? 80 : 443);
      const proxy = shouldUseProxy(parsed.hostname) ? parseProxy(getProxy()) : null;

      const reqOpts = {
        method: m,
        hostname: parsed.hostname,
        port,
        path: parsed.pathname + parsed.search,
        headers: { 'User-Agent': UA, ...hdrs },
        timeout,
        agent: getAgent(isHttp, proxy),
      };

      const req = lib.request(reqOpts, (res) => {
        const code = res.statusCode;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
          res.resume();
          if (++redirects > maxRedirects) return fail(new Error('重定向次数过多'));
          const next = new URL(res.headers.location, u).toString();
          // 带请求体被重定向时：303 以及 POST 的 301/302 按惯例改为 GET
          const toGet = !!b && (code === 303 || ((code === 301 || code === 302) && m === 'POST'));
          if (toGet) {
            const rest = { ...hdrs };
            for (const k of Object.keys(rest)) {
              if (k.toLowerCase() === 'content-length' || k.toLowerCase() === 'content-type') delete rest[k];
            }
            return attempt(next, 'GET', null, rest);
          }
          return attempt(next, m, b, hdrs);
        }
        if (settled) { res.resume(); return; }
        settled = true;
        // 记录重定向后的真实地址，供健康度统计与错误信息使用
        res.finalUrl = u;
        resolve(res);
      });
      if (signal) {
        const onAbort = () => { req.destroy(new AbortedError()); };
        signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => signal.removeEventListener('abort', onAbort));
      }
      req.on('timeout', () => { req.destroy(new Error(`请求超时: ${u}`)); });
      req.on('error', fail);
      if (b) req.write(b);
      req.end();
    };
    attempt(urlStr, method, body, headers);
  });
}

/** 读取整个响应体；支持 gzip / deflate / br */
function readBody(res, { limit = 100 * 1024 * 1024, urlStr = '' } = {}) {
  const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
  let stream = res;
  if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
  else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
  else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

  const chunks = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    res.on('error', fail);
    res.on('aborted', () => fail(new Error('连接被中断')));
    stream.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        try { res.destroy(); } catch (e) { /* ignore */ }
        return fail(new Error('响应体过大'));
      }
      chunks.push(c);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const buf = Buffer.concat(chunks);
      if (res.statusCode >= 400) return reject(httpError(res.statusCode, urlStr, buf.toString('utf8')));
      resolve(buf);
    });
    stream.on('error', fail);
  });
}

async function requestBuffer(urlStr, opts = {}) {
  const res = await requestRaw(urlStr, {
    ...opts,
    headers: { 'Accept-Encoding': 'gzip, deflate, br', ...(opts.headers || {}) },
  });
  try {
    return await readBody(res, { limit: opts.maxBytes, urlStr });
  } catch (e) {
    if (e && !e.finalUrl) e.finalUrl = res.finalUrl || urlStr;
    throw e;
  }
}

function resolveUrlList(urlStr, urls) {
  if (typeof urls === 'function') {
    try { return urls() || []; } catch (e) { return []; }
  }
  if (urls && urls.length) return urls;
  return [urlStr];
}

/** 带重试与换源的 GET（用于元数据/清单等小请求） */
async function getJson(urlStr, opts = {}) {
  const { retries = 3, signal, urls } = opts;
  const list = orderUrls(resolveUrlList(urlStr, urls));
  let lastErr;
  for (const u of list) {
    const t0 = Date.now();
    try {
      const data = await withRetry(
        () => requestBuffer(u, {
          ...opts,
          headers: { Accept: 'application/json', ...(opts.headers || {}) },
        }).then((buf) => JSON.parse(buf.toString('utf8'))),
        { retries, signal }
      );
      noteSuccess(u, Date.now() - t0, 0);
      return data;
    } catch (e) {
      if (e && e.aborted) throw e;
      lastErr = e;
      noteFailure(u, !!e.fatal, e && e.finalUrl);
      if (e && e.fatal) continue; // 该地址不可用，立刻换下一个源
    }
  }
  throw lastErr;
}

function readJsonResponse(res, urlStr) {
  return readBody(res, { urlStr }).then((buf) => {
    const text = buf.toString('utf8');
    try { return text ? JSON.parse(text) : null; } catch (e) { return text; }
  });
}

async function postJson(urlStr, body, opts = {}) {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  const res = await requestRaw(urlStr, {
    method: 'POST',
    ...opts,
    body: data,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': data.length,
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate, br',
      ...(opts.headers || {}),
    },
  });
  return readJsonResponse(res, urlStr);
}

async function postForm(urlStr, form, opts = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) params.append(k, v);
  const data = Buffer.from(params.toString(), 'utf8');
  const res = await requestRaw(urlStr, {
    method: 'POST',
    ...opts,
    body: data,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': data.length,
      'Accept-Encoding': 'gzip, deflate, br',
      ...(opts.headers || {}),
    },
  });
  return readJsonResponse(res, urlStr);
}

/* ---------------- 节点测速（自动选源） ---------------- */

let rankAt = 0;
let ranking = null;

async function probeMirror(key, signal) {
  const url = MIRRORS[key].manifest;
  const t0 = Date.now();
  try {
    const res = await requestRaw(url, { timeout: 12000, signal });
    const buf = await readBody(res, { urlStr: url });
    const ms = Math.max(1, Date.now() - t0);
    noteSuccess(url, ms, buf.length, res.finalUrl);
    return { key, ok: true, ms, bytes: buf.length };
  } catch (e) {
    noteFailure(url, !!(e && e.fatal), e && e.finalUrl);
    return { key, ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/**
 * 并发测一遍各镜像的清单下载速度，把结果写进主机健康度，
 * 之后 urlsFor() 的自动排序就能直接选最快的源。
 * 结果 10 分钟内不会重复测。
 */
async function rankMirrors(opts = {}) {
  const { force = false, signal } = opts;
  const now = Date.now();
  if (!force && ranking && now - rankAt < 10 * 60 * 1000) return ranking;
  if (ranking) {
    try { await ranking; } catch (e) { /* ignore */ }
    if (!force && Date.now() - rankAt < 10 * 60 * 1000) return ranking;
  }
  rankAt = now;
  ranking = Promise.all(Object.keys(MIRRORS).map((k) => probeMirror(k, signal)))
    .then((list) => {
      rankAt = Date.now();
      return list;
    })
    .catch(() => []);
  return ranking;
}

/* ---------------- 文件校验 ---------------- */

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function safeUnlink(file) {
  try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e) { /* ignore */ }
}

/** 判断已有文件是否可用 */
async function fileMatches(dest, sha1, size) {
  if (!fs.existsSync(dest)) return false;
  const st = fs.statSync(dest);
  if (size && st.size !== size) return false;
  if (sha1) return (await sha1File(dest)) === sha1;
  return true;
}

/** 落盘：Windows 上目标被占用时先删再改名 */
function moveIntoPlace(tmp, dest) {
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    if (e && (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EEXIST')) {
      try { fs.unlinkSync(dest); } catch (e2) { /* ignore */ }
      fs.renameSync(tmp, dest);
    } else {
      throw e;
    }
  }
}

/* ---------------- 单文件下载 ---------------- */

/**
 * 尝试从一个地址下载到 .part。
 * 返回 { resumed, ms, bytes, finalUrl }；失败抛错（err.fatal 表示该地址不可用）。
 */
async function downloadOnce(url, tmp, opts = {}) {
  const {
    sha1,
    size,
    resume = true,
    stallTimeout = 30000,
    signal,
    onProgress,
    timeout,
  } = opts;

  const t0 = Date.now();
  const release = await acquireHost(hostOf(url), signal);
  try {
    let offset = 0;
    if (resume && fs.existsSync(tmp)) {
      try { offset = fs.statSync(tmp).size; } catch (e) { offset = 0; }
      if (size && offset > size) { safeUnlink(tmp); offset = 0; }
    }

    const headers = {};
    if (offset > 0) headers.Range = `bytes=${offset}-`;

    const res = await requestRaw(url, { timeout: timeout || 60000, headers, signal });
    const finalUrl = res.finalUrl || url;
    try {
      const code = res.statusCode;
      if (code === 429 || code === 503) {
        const ra = Number(res.headers['retry-after'] || 0);
        const waitMs = ra > 0 ? Math.min(60000, ra * 1000) : 2000;
        noteRateLimit(finalUrl, waitMs);
        res.resume();
        const err = httpError(code, url);
        err.fatal = false;
        err.retryAfter = waitMs;
        throw err;
      }
      if (code >= 400) {
        res.resume();
        if (code === 416) safeUnlink(tmp);
        const err = httpError(code, url);
        if (code === 416) err.fatal = false; // 续传位置失效，重来即可
        throw err;
      }

      let append = offset > 0 && code === 206;
      if (append) {
        const cr = res.headers['content-range'];
        const m = cr && /bytes\s+(\d+)-/i.exec(cr);
        if (m && Number(m[1]) !== offset) {
          // 服务端给的范围与请求不一致，丢弃半截文件重来
          res.destroy();
          safeUnlink(tmp);
          throw new Error('续传位置与服务器不一致');
        }
      }
      if (offset > 0 && code !== 206) {
        // 服务端不支持续传：从头开始
        append = false;
        offset = 0;
      }

      const contentLength = Number(res.headers['content-length'] || 0);
      const total = size || (append ? offset + contentLength : contentLength) || 0;
      let received = append ? offset : 0;
      // 只有从头下载才能边下边算哈希；续传时回读整个文件
      const hash = sha1 && !append ? crypto.createHash('sha1') : null;

      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(tmp, append ? { flags: 'a' } : { flags: 'w' });
        let stallTimer = null;
        let finished = false;
        let lastReport = 0;
        const done = (err) => {
          if (finished) return;
          finished = true;
          if (stallTimer) clearTimeout(stallTimer);
          if (signal) signal.removeEventListener('abort', onAbort);
          if (err) {
            // 释放连接，避免 keep-alive 连接池里留下半截响应
            try { res.destroy(); } catch (e) { /* ignore */ }
            try { ws.destroy(); } catch (e) { /* ignore */ }
            return reject(err);
          }
          resolve();
        };
        const onAbort = () => {
          // 先定错误再销毁：destroy 会同步触发 close，避免错误信息被「连接被中断」覆盖
          done(new AbortedError());
        };
        const arm = () => {
          if (!stallTimeout) return;
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            done(new Error('下载停滞超时'));
          }, stallTimeout);
        };
        if (signal) {
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
        }
        res.on('data', (c) => {
          received += c.length;
          if (hash) hash.update(c);
          arm();
          if (onProgress) {
            const now = Date.now();
            if (now - lastReport >= 100) {
              lastReport = now;
              onProgress(received, total);
            }
          }
        });
        res.on('error', (e) => done(e));
        res.on('aborted', () => done(new Error('连接被中断')));
        res.on('close', () => { if (!res.complete) done(new Error('连接被中断')); });
        res.pipe(ws);
        ws.on('finish', () => {
          if (onProgress) onProgress(received, total);
          done();
        });
        ws.on('error', (e) => done(e));
        arm();
      });

      if (!append && contentLength && received !== contentLength) {
        throw new Error(`响应长度不符（期望 ${contentLength}，实际 ${received}）`);
      }
      if (size && received !== size) {
        throw new Error(`大小不符（期望 ${size}，实际 ${received}）`);
      }
      if (sha1) {
        const actual = hash ? hash.digest('hex') : await sha1File(tmp);
        if (actual !== sha1) {
          safeUnlink(tmp);
          throw new Error(`SHA1 校验失败 (期望 ${sha1}, 实际 ${actual})`);
        }
      }
      return { resumed: append, ms: Date.now() - t0, bytes: received, finalUrl };
    } catch (e) {
      if (e && !e.finalUrl) e.finalUrl = finalUrl;
      throw e;
    }
  } finally {
    release();
  }
}

/**
 * 下载单个文件到磁盘。
 * - 支持断点续传（Range）与 .part 残留复用
 * - 候选地址每次尝试前重新排序（urls 可以是数组，也可以是返回数组的函数）
 * - 致命错误立刻换源；全部候选都不可用时可调用 resolveFallbacks 取备用地址
 * - 支持 AbortSignal 取消（取消时保留 .part 以便后续续传）
 * - 支持 sha1 / size 校验，校验失败自动重下
 */
async function downloadFile(urlStr, dest, opts = {}) {
  const {
    sha1,
    size,
    onProgress,
    onRetry,
    retries = 4,
    force = false,
    signal,
    urls,
    resume = true,
    stallTimeout = 30000,
    resolveFallbacks,
  } = opts;

  if (!force && (await fileMatches(dest, sha1, size))) {
    return { skipped: true, path: dest };
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  if (force) safeUnlink(tmp);

  // .part 已经完整（上次改名失败等）：直接校验后落盘
  if (resume && size && fs.existsSync(tmp)) {
    try {
      if (fs.statSync(tmp).size === size) {
        if (!sha1 || (await sha1File(tmp)) === sha1) {
          moveIntoPlace(tmp, dest);
          return { skipped: false, path: dest, resumed: true };
        }
        safeUnlink(tmp);
      }
    } catch (e) { /* 重新下载 */ }
  }

  const extra = [];
  const dead = new Set();
  let tried = new Set();
  let maxAttempts = Math.max(retries, resolveUrlList(urlStr, urls).length);
  let attempts = 0;
  let fallbackUsed = false;
  let lastErr;
  let guard = 0;

  while (attempts < maxAttempts && guard++ < 200) {
    throwIfAborted(signal);
    const candidates = orderUrls([...resolveUrlList(urlStr, urls), ...extra]);
    let url = candidates.find((c) => !dead.has(c) && !tried.has(c));
    if (!url) {
      if (tried.size) {
        tried = new Set(); // 一轮走完，重新从头开始（保留死地址排除）
        url = candidates.find((c) => !dead.has(c));
      }
    }
    if (!url) {
      if (resolveFallbacks && !fallbackUsed) {
        fallbackUsed = true;
        let more = [];
        try { more = (await resolveFallbacks(lastErr)) || []; } catch (e) { more = []; }
        const fresh = more.filter((u) => u && !dead.has(u) && !candidates.includes(u));
        if (fresh.length) {
          extra.push(...fresh);
          maxAttempts += fresh.length;
          continue;
        }
      }
      break;
    }

    tried.add(url);
    attempts++;
    try {
      const r = await downloadOnce(url, tmp, { sha1, size, resume, stallTimeout, signal, onProgress, timeout: opts.timeout });
      moveIntoPlace(tmp, dest);
      noteSuccess(url, r.ms, r.bytes, r.finalUrl);
      return { skipped: false, path: dest, resumed: r.resumed };
    } catch (e) {
      if (e && e.aborted) throw e;
      if (signal && signal.aborted) throw new AbortedError();
      lastErr = e;
      noteFailure(url, !!e.fatal, e && e.finalUrl);
      if (e && e.fatal) {
        dead.add(url);
        continue; // 立刻换下一个源
      }
      const nextUntried = orderUrls([...resolveUrlList(urlStr, urls), ...extra])
        .some((c) => !dead.has(c) && !tried.has(c));
      const waitMs = nextUntried ? 0 : backoffMs(attempts);
      if (onRetry) {
        try { onRetry({ attempt: attempts, url, error: e, waitMs }); } catch (e2) { /* ignore */ }
      }
      if (waitMs > 0 && attempts < maxAttempts) await sleep(waitMs, signal);
    }
  }

  const host = hostOf(urlStr);
  throw new Error(`下载失败 ${host ? `[${host}] ` : ''}${urlStr}: ${lastErr && lastErr.message ? lastErr.message : '未知错误'}（已尝试 ${attempts} 次）`);
}

/* ---------------- 并发池 ---------------- */

/** 取下载项的展示名：优先 meta.name，其次 url / dest 的文件名 */
function itemName(item) {
  const meta = item && item.meta;
  if (!meta) return '';
  if (meta.name) return String(meta.name);
  const raw = meta.url || meta.dest || '';
  const base = String(raw).split(/[\\/]/).pop();
  return base || '';
}

/**
 * 文件事件路由表：按 AbortSignal 关联到具体任务。
 * 下载池创建时都带着任务的 signal，用它当键就不必改遍每个调用点。
 */
const fileSinkBySignal = new Map();

function setFileSink(signal, fn) {
  if (!signal) return;
  if (fn) fileSinkBySignal.set(signal, fn);
  else fileSinkBySignal.delete(signal);
}

function fileSinkFor(signal) {
  return (signal && fileSinkBySignal.get(signal)) || null;
}

/**
 * 并发池：控制同时下载数量，汇总进度。
 * - 默认「尽力而为」：单个任务失败不中断其余任务；全部跑完后对失败任务降并发补跑若干轮
 * - onProgress(done, total, failed, extra)：extra 含字节进度与重试信息
 * - onFile(type, name, info)：文件级事件，type 为 start / progress / end
 * - tolerateFailures 为真时不抛错，改为在返回值里给出 failures
 */
class DownloadPool {
  constructor(concurrency = 8, opts = {}) {
    this.concurrency = Math.max(1, Number(concurrency) || 1);
    this.queue = [];
    this.active = 0;
    this.done = 0;
    this.total = 0;
    this.onProgress = null;
    this.aborted = false;
    this.signal = opts.signal || null;
    this.continueOnError = opts.continueOnError !== false;
    this.retryRounds = opts.retryRounds === undefined ? 1 : Number(opts.retryRounds) || 0;
    this.tolerateFailures = !!opts.tolerateFailures;
    this.failures = [];
    this.failed = 0;
    this.results = [];
    this.bytesTotal = 0;
    this.retrying = 0;
    this.round = 0;
    this.lastEmit = 0;
    this.metaItems = new Map();
    /** 文件级事件回调，由调用方挂上，用于任务中心展示"正在下载哪个文件" */
    this.onFile = opts.onFile || fileSinkFor(this.signal) || null;
  }

  add(task, meta) {
    const size = meta && Number(meta.size) > 0 ? Number(meta.size) : 0;
    const item = { task, meta, done: false, error: null, bytes: 0, size };
    this.queue.push(item);
    this.total++;
    this.bytesTotal += size;
    if (meta && typeof meta === 'object') this.metaItems.set(meta, item);
    return item;
  }

  /** 给某个任务用的字节进度回调（meta 需与 add 时一致） */
  progressFor(meta) {
    const item = meta && typeof meta === 'object' ? this.metaItems.get(meta) : null;
    if (!item) return null;
    const name = itemName(item);
    if (name) this._notifyFile('start', name, { size: item.size });
    return (received, total) => {
      if (total && !item.size) {
        item.size = Number(total) || 0;
        this.bytesTotal += item.size;
      }
      item.bytes = Math.min(Number(received) || 0, item.size || Number(received) || 0);
      if (name) this._notifyFile('progress', name, { bytes: item.bytes, size: item.size });
      this._emit(false);
    };
  }

  /** 文件级事件回调：onFile('start'|'progress'|'end', name, info) */
  _notifyFile(type, name, info) {
    if (!this.onFile || !name) return;
    try { this.onFile(type, name, info || {}); } catch (e) { /* 文件事件出错不影响下载 */ }
  }

  _bytesDone() {
    let sum = 0;
    for (const item of this.queue) sum += item.done ? (item.size || item.bytes) : item.bytes;
    return sum;
  }

  _emit(force) {
    if (!this.onProgress) return;
    const now = Date.now();
    if (!force && now - this.lastEmit < 200) return;
    this.lastEmit = now;
    try {
      this.onProgress(this.done, this.total, this.failed, {
        bytesDone: this._bytesDone(),
        bytesTotal: this.bytesTotal,
        retrying: this.retrying,
        round: this.round,
      });
    } catch (e) { /* 进度回调出错不影响下载 */ }
  }

  async _drain(items, concurrency) {
    const queue = items.slice();
    const next = async () => {
      while (queue.length) {
        if (this.aborted || (this.signal && this.signal.aborted)) throw new AbortedError();
        const item = queue.shift();
        this.active++;
        const name = itemName(item);
        try {
          this.results.push(await item.task());
          if (item.error) { item.error = null; this.failed--; }
          if (!item.done) { item.done = true; this.done++; }
          if (item.size) item.bytes = item.size;
          if (name) this._notifyFile('end', name, { ok: true, size: item.size || item.bytes });
        } catch (e) {
          if (e && e.aborted) throw e;
          if (this.signal && this.signal.aborted) throw new AbortedError();
          if (!item.error) this.failed++;
          item.error = e;
          if (name) this._notifyFile('end', name, { ok: false, size: item.size || item.bytes });
          if (!this.continueOnError) throw e;
        } finally {
          this.active--;
          this._emit(true);
        }
      }
    };
    const n = Math.max(1, Math.min(concurrency, queue.length || 1));
    await Promise.all(Array.from({ length: n }, next));
  }

  async run() {
    let pending = this.queue.slice();
    let round = 0;
    for (;;) {
      this.round = round;
      this.retrying = round > 0 ? pending.length : 0;
      this._emit(true);
      const conc = round === 0 ? this.concurrency : Math.max(2, Math.ceil(this.concurrency / 2));
      await this._drain(pending, conc);
      if (this.aborted || (this.signal && this.signal.aborted)) throw new AbortedError();
      const failed = this.queue.filter((item) => item.error);
      if (!failed.length || round >= this.retryRounds) {
        this.failures = failed.map((f) => ({ error: f.error, meta: f.meta }));
        break;
      }
      round++;
      this.retrying = failed.length;
      this._emit(true);
      await sleep(1000 * round, this.signal);
      pending = failed;
    }
    this.retrying = 0;
    this._emit(true);

    if (this.failures.length && !this.tolerateFailures) {
      const first = this.failures.slice(0, 3).map((f) => {
        const target = f.meta && (f.meta.name || f.meta.url || f.meta.dest);
        return `${target ? target + '：' : ''}${f.error && f.error.message ? f.error.message : String(f.error)}`;
      });
      const err = new Error(
        `有 ${this.failures.length} 个文件下载失败\n${first.join('\n')}${this.failures.length > 3 ? '\n…' : ''}`
      );
      err.failures = this.failures;
      throw err;
    }
    return { results: this.results, failures: this.failures };
  }

  abort() {
    this.aborted = true;
  }
}

/* ---------------- 节点测速 ---------------- */

/**
 * 测量节点延迟（TCP 连接耗时，毫秒）。
 * 支持 tcp://host:port、http(s)://host[:port]、host:port。
 */
function measureEndpoint(endpoint, timeout = 5000) {
  return new Promise((resolve) => {
    let host;
    let port;
    const raw = String(endpoint || '').trim();
    try {
      if (/^[a-z]+:\/\//i.test(raw)) {
        const u = new URL(raw);
        host = u.hostname;
        port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : u.protocol === 'http:' ? 80 : 11010);
      } else {
        const idx = raw.lastIndexOf(':');
        host = idx > 0 ? raw.slice(0, idx) : raw;
        port = idx > 0 ? Number(raw.slice(idx + 1)) || 11010 : 11010;
      }
    } catch (e) {
      return resolve({ endpoint: raw, ok: false, error: '地址格式无效' });
    }
    if (!host) return resolve({ endpoint: raw, ok: false, error: '地址格式无效' });

    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) { /* ignore */ }
      resolve({ endpoint: raw, host, port, ok, latency: ok ? Date.now() - start : null, error: error || null });
    };
    socket.setTimeout(timeout);
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false, '超时'));
    socket.on('error', (e) => finish(false, e.code || e.message));
  });
}

/** 并发测量一组节点，按延迟升序返回 */
async function measureNodes(list, concurrency = 6) {
  const out = [];
  const queue = list.slice();
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift();
      out.push(await measureEndpoint(item));
    }
  };
  const n = Math.max(1, Math.min(concurrency, queue.length || 1));
  await Promise.all(Array.from({ length: n }, worker));
  return out.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    return (a.latency || 0) - (b.latency || 0);
  });
}

/** 主机健康度快照（诊断用） */
function hostReport() {
  const now = Date.now();
  const out = [];
  for (const [host, s] of hostStats) {
    out.push({
      host,
      ok: s.ok,
      fail: s.fail,
      failStreak: s.failStreak,
      cooling: s.cooldownUntil > now || s.pauseUntil > now,
      emaMs: Math.round(s.emaMs || 0),
      speedKBs: Math.round((s.emaSpeed || 0) / 1024),
    });
  }
  return out.sort((a, b) => b.ok + b.fail - (a.ok + a.fail));
}

module.exports = {
  UA,
  MIRRORS,
  AbortedError,
  setMirror,
  getMirror,
  mirrorName,
  setAutoFallback,
  getAutoFallback,
  setProxy,
  getProxy,
  setHostLimit,
  urlsFor,
  withRetry,
  requestRaw,
  requestBuffer,
  getJson,
  postJson,
  postForm,
  downloadFile,
  fileMatches,
  sha1File,
  DownloadPool,
  setFileSink,
  measureEndpoint,
  measureNodes,
  rankMirrors,
  hostReport,
  resetAgents,
  orderUrls,
};
