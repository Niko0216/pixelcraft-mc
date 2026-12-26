'use strict';
/**
 * 服务器：Minecraft 状态协议直连 ping（低延迟、免第三方）+ 服务器列表管理。
 */
const net = require('net');
const dns = require('dns').promises;
const config = require('./config');

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset) {
  let numRead = 0;
  let result = 0;
  let read;
  do {
    if (offset + numRead >= buf.length) return null;
    read = buf[offset + numRead];
    const value = read & 0x7f;
    result |= value << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt 过长');
  } while ((read & 0x80) !== 0);
  return { value: result, size: numRead };
}

function packet(id, data) {
  const idBuf = writeVarInt(id);
  const body = Buffer.concat([idBuf, data]);
  return Buffer.concat([writeVarInt(body.length), body]);
}

function stringBuf(str) {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([writeVarInt(b.length), b]);
}

function parseHost(input) {
  let host = String(input || '').trim();
  let port = 25565;
  host = host.replace(/^minecraft:\/\//i, '');
  const m = host.match(/^\[([^\]]+)\]:(\d+)$/);
  if (m) { host = m[1]; port = parseInt(m[2], 10); }
  else if (host.includes(':')) {
    const idx = host.lastIndexOf(':');
    const p = parseInt(host.slice(idx + 1), 10);
    if (!Number.isNaN(p)) { port = p; host = host.slice(0, idx); }
  }
  if (!host) throw new Error('请输入服务器地址');
  return { host, port };
}

async function resolveSrv(host) {
  try {
    const records = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (records && records.length) {
      return { host: records[0].name, port: records[0].port };
    }
  } catch (e) { /* 无 SRV */ }
  return null;
}

/**
 * 直连 ping：返回 { online, latency, version, players, motd, icon }
 */
function pingRaw(host, port, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let buf = Buffer.alloc(0);
    let done = false;
    let handshakeSent = false;

    const finish = (err, data) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch (e) { /* ignore */ }
      if (err) return reject(err);
      resolve(data);
    };

    socket.setTimeout(timeout);
    socket.on('timeout', () => finish(new Error('连接超时')));
    socket.on('error', (e) => finish(e));
    socket.on('connect', () => {
      const hs = packet(0x00, Buffer.concat([
        writeVarInt(47), // 协议号，状态查询不校验
        stringBuf(host),
        (() => { const b = Buffer.alloc(2); b.writeUInt16BE(port); return b; })(),
        writeVarInt(1), // next state: status
      ]));
      socket.write(hs);
      socket.write(packet(0x00, Buffer.alloc(0))); // status request
      handshakeSent = true;
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        const len = readVarInt(buf, 0);
        if (!len) return;
        const total = len.size + len.value;
        if (buf.length < total) return;
        let offset = len.size;
        const pid = readVarInt(buf, offset);
        offset += pid.size;
        if (pid.value !== 0x00) return finish(new Error('意外的响应包'));
        const strLen = readVarInt(buf, offset);
        offset += strLen.size;
        const json = buf.slice(offset, offset + strLen.value).toString('utf8');
        const data = JSON.parse(json);
        const latency = Date.now() - start;
        finish(null, {
          online: true,
          latency,
          host,
          port,
          version: data.version ? { name: data.version.name, protocol: data.version.protocol } : null,
          players: data.players ? { max: data.players.max, online: data.players.online, sample: data.players.sample || [] } : null,
          motd: data.description,
          icon: data.favicon || null,
          raw: data,
        });
      } catch (e) {
        finish(e);
      }
    });
  });
}

function flattenMotd(desc) {
  if (!desc) return '';
  if (typeof desc === 'string') return desc;
  let out = '';
  const walk = (n) => {
    if (!n) return;
    if (typeof n === 'string') { out += n; return; }
    if (n.text) out += n.text;
    if (Array.isArray(n.extra)) n.extra.forEach(walk);
  };
  walk(desc);
  return out;
}

function stripColor(s) {
  return String(s || '').replace(/§[0-9a-fk-or]/g, '');
}

async function ping(address) {
  const { host, port } = parseHost(address);
  let target = { host, port };
  const srv = await resolveSrv(host);
  if (srv) target = srv;
  try {
    const res = await pingRaw(target.host, target.port);
    res.motdText = stripColor(flattenMotd(res.motd));
    return res;
  } catch (e) {
    // 兜底：第三方状态接口
    try {
      const data = await net.getJson(`https://api.mcsrvstat.us/2/${encodeURIComponent(host)}:${port}`, { timeout: 8000 });
      if (data && data.online) {
        return {
          online: true,
          latency: null,
          host,
          port,
          version: data.version ? { name: data.version } : null,
          players: data.players ? { online: data.players.online, max: data.players.max } : null,
          motdText: stripColor(flattenMotd(data.motd && data.motd.clean ? { text: data.motd.clean } : data.motd)),
          icon: data.icon || null,
          viaApi: true,
        };
      }
    } catch (_) { /* ignore */ }
    return { online: false, host, port, error: e.message };
  }
}

/* ---------------- 列表管理 ---------------- */

function listServers() {
  return config.getServers();
}

function addServer(name, address) {
  const list = config.getServers();
  const { host, port } = parseHost(address);
  const item = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: name || host, address: port === 25565 ? host : `${host}:${port}`, host, port };
  list.push(item);
  config.setServers(list);
  return item;
}

function removeServer(id) {
  const list = config.getServers().filter((s) => s.id !== id);
  config.setServers(list);
  return list;
}

function updateServer(id, patch) {
  const list = config.getServers();
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) throw new Error('服务器不存在');
  list[idx] = { ...list[idx], ...patch };
  config.setServers(list);
  return list[idx];
}

module.exports = {
  ping,
  pingRaw,
  parseHost,
  listServers,
  addServer,
  removeServer,
  updateServer,
  flattenMotd,
  stripColor,
};
