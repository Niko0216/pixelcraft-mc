'use strict';
/**
 * 诊断包：把排障需要的信息打成一个 zip，方便反馈问题。
 * 只收集日志、配置与运行环境信息，并对令牌类内容做脱敏。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const { P, instanceDir } = require('./paths');

/** 单个日志最多带这么多（取末尾） */
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_CRASH_BYTES = 512 * 1024;
const MAX_CRASH_REPORTS = 3;

/** 脱敏：令牌、密码、密钥一律打码 */
function redact(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/\b((?:access|session|client|refresh|id)[_-]?token|token|password|passwd|secret|authorization|api[_-]?key)(\s*[:=]\s*"?)([^\s"',;]{6,})/gi, '$1$2***')
    .replace(/(--accessToken\s+)(\S+)/g, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1***');
}

/** 读取文件末尾若干字节（按行对齐） */
function tailFile(file, maxBytes) {
  let buf;
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    try {
      buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
    } finally { fs.closeSync(fd); }
    if (start > 0) {
      const nl = buf.indexOf(0x0a);
      if (nl >= 0 && nl < buf.length - 1) buf = buf.slice(nl + 1);
    }
  } catch (e) {
    return null;
  }
  return buf;
}

function listFiles(dir, filter) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => (filter ? filter(f) : true))
      .map((f) => {
        const full = path.join(dir, f);
        let st;
        try { st = fs.statSync(full); } catch (e) { return null; }
        return st.isFile() ? { name: f, path: full, size: st.size, mtime: st.mtimeMs } : null;
      })
      .filter(Boolean);
  } catch (e) {
    return [];
  }
}

function fmtBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = Number(bytes) || 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** 运行环境与配置摘要 */
function systemReport(ctx = {}) {
  const lines = [];
  const now = new Date();
  lines.push('PixelCraft mc 诊断包');
  lines.push(`生成时间：${now.toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`启动器版本：${ctx.appVersion || '-'}`);
  lines.push(`系统：${process.platform} ${process.arch} ${os.release()}`);
  lines.push(`CPU：${os.cpus()[0] ? os.cpus()[0].model : '-'} × ${os.cpus().length}`);
  lines.push(`内存：${fmtBytes(os.totalmem())}（空闲 ${fmtBytes(os.freemem())}）`);
  lines.push(`Node：${process.versions.node}${process.versions.electron ? ` · Electron ${process.versions.electron}` : ''}`);

  const s = ctx.settings || {};
  lines.push('');
  lines.push('---- 设置 ----');
  lines.push(`下载源：${s.mirror || 'official'}（自动回退：${s.autoMirrorFallback === false ? '关' : '开'}）`);
  lines.push(`代理：${s.proxy ? '已配置' : '未配置（跟随系统）'}`);
  lines.push(`并发下载：${s.concurrency || '-'}`);
  lines.push(`内存：${s.minMemory || '-'} ~ ${s.maxMemory || '-'} MB`);
  lines.push(`Java：${s.javaMode === 'custom' ? `手动（${s.javaPath || '未填写'}）` : '自动'}`);
  lines.push(`额外 JVM 参数：${s.jvmArgs || '无'}`);
  lines.push(`额外游戏参数：${s.gameArgs || '无'}`);

  if (ctx.javaList && ctx.javaList.length) {
    lines.push('');
    lines.push('---- 本机 Java ----');
    ctx.javaList.forEach((j) => lines.push(`Java ${j.major} · ${j.path}`));
  }
  if (ctx.runtimes && ctx.runtimes.length) {
    lines.push('');
    lines.push('---- 已下载的官方运行时 ----');
    ctx.runtimes.forEach((r) => lines.push(`${r.component} · ${r.version || ''}`));
  }

  const instances = ctx.instances || [];
  lines.push('');
  lines.push(`---- 实例（${instances.length} 个）----`);
  instances.forEach((i) => {
    lines.push(`${i.name} · ${i.versionId}${i.loader && i.loader !== 'vanilla' ? ` · ${i.loader} ${i.loaderVersion || ''}` : ''}`);
  });

  const accounts = ctx.accounts || [];
  lines.push('');
  lines.push(`---- 账号（${accounts.length} 个，仅昵称与类型）----`);
  accounts.forEach((a) => lines.push(`${a.name} · ${a.type}`));

  return lines.join('\n');
}

function readme() {
  return [
    'PixelCraft mc 诊断包',
    '',
    '内容：',
    '  system.txt              运行环境与设置摘要',
    '  config.redacted.json    启动器配置（已脱敏，不含账号令牌）',
    '  logs/                   启动器自身日志（末尾片段）',
    '  instances/<实例>/       各实例最新游戏日志、崩溃报告与模组清单',
    '',
    '隐私说明：',
    '  - 不会包含账号令牌、密码与皮肤站登录信息',
    '  - 日志中的 token / password / secret 已替换为 ***',
    '  - 日志里可能出现游戏内玩家名、服务器地址等信息，介意请先自行查看',
  ].join('\n');
}

/**
 * 生成诊断包。
 * ctx: { appVersion, settings, instances, accounts, javaList, runtimes, destFile }
 */
function buildBundle(ctx = {}) {
  const destFile = ctx.destFile;
  if (!destFile) throw new Error('缺少输出路径');

  const zip = new AdmZip();
  let entries = 0;

  zip.addFile('README.txt', Buffer.from(readme(), 'utf8'));
  zip.addFile('system.txt', Buffer.from(redact(systemReport(ctx)), 'utf8'));
  entries += 2;

  const safeSettings = { ...(ctx.settings || {}) };
  if (safeSettings.msClientId) safeSettings.msClientId = '***';
  const config = {
    settings: safeSettings,
    instances: (ctx.instances || []).map((i) => ({ ...i })),
    selectedInstance: ctx.selectedInstance || null,
    accounts: (ctx.accounts || []).map((a) => ({ name: a.name, type: a.type, uuid: a.uuid })),
  };
  zip.addFile('config.redacted.json', Buffer.from(JSON.stringify(config, null, 2), 'utf8'));
  entries++;

  // 启动器日志
  for (const f of listFiles(P.logs)) {
    const buf = tailFile(f.path, MAX_LOG_BYTES);
    if (!buf) continue;
    zip.addFile(`logs/${f.name}`, Buffer.from(redact(buf.toString('utf8')), 'utf8'));
    entries++;
  }

  // 各实例
  for (const inst of ctx.instances || []) {
    const dir = instanceDir(inst.id);
    if (!fs.existsSync(dir)) continue;
    const folder = `instances/${String(inst.name).replace(/[\\/:*?"<>|]/g, '_')}__${inst.id}`;

    const latest = path.join(dir, 'logs', 'latest.log');
    if (fs.existsSync(latest)) {
      const buf = tailFile(latest, MAX_LOG_BYTES);
      if (buf) {
        zip.addFile(`${folder}/latest.log`, Buffer.from(redact(buf.toString('utf8')), 'utf8'));
        entries++;
      }
    }

    const crashes = listFiles(path.join(dir, 'crash-reports'))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, MAX_CRASH_REPORTS);
    for (const c of crashes) {
      const buf = tailFile(c.path, MAX_CRASH_BYTES);
      if (!buf) continue;
      zip.addFile(`${folder}/crash-reports/${c.name}`, Buffer.from(redact(buf.toString('utf8')), 'utf8'));
      entries++;
    }

    const modsDir = path.join(dir, 'mods');
    const mods = listFiles(modsDir, (f) => /\.jar(\.disabled)?$/i.test(f));
    if (mods.length) {
      const text = mods
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => `${m.name}\t${m.size} 字节\t${new Date(m.mtime).toLocaleString('zh-CN', { hour12: false })}`)
        .join('\n');
      zip.addFile(`${folder}/mods.txt`, Buffer.from(text, 'utf8'));
      entries++;
    }
  }

  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  zip.writeZip(destFile);
  return { file: destFile, size: fs.statSync(destFile).size, entries };
}

module.exports = { buildBundle, redact, systemReport, tailFile };
