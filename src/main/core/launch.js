'use strict';
/**
 * 启动游戏：参数组装、原生库处理、进程拉起与日志转发。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const mojang = require('./mojang');
const java = require('./java');
const accounts = require('./accounts');
const net = require('./net');
const config = require('./config');
const diagnose = require('./diagnose');
const { P, ensureInstance } = require('./paths');

const LAUNCHER_NAME = 'PixelCraft mc';

function launcherVersion() {
  try {
    return require('electron').app.getVersion();
  } catch (e) {
    return '1.3.0';
  }
}

/* ---------------- 原生库 ---------------- */

const NATIVE_EXT = ['.dll', '.so', '.dylib', '.jnilib'];

function isNativeFile(name) {
  const lower = name.toLowerCase();
  return NATIVE_EXT.some((e) => lower.endsWith(e));
}

/**
 * 解压原生库。
 * - 旧版本：全部解压到 natives 根目录
 * - 26.x：额外创建 java/jna/lwjgl/netty 四个子目录（游戏通过 classpath 内 jar 自解压）
 */
function extractNatives(nativeJars, nativesDir, version) {
  fs.mkdirSync(nativesDir, { recursive: true });

  // 判断是否为新版四子目录结构
  const jvmArgs = JSON.stringify((version.arguments && version.arguments.jvm) || []);
  const usesSubdirs = /\$\{natives_directory\}\/(java|jna|lwjgl|netty)/.test(jvmArgs);
  if (usesSubdirs) {
    for (const sub of ['java', 'jna', 'lwjgl', 'netty']) {
      fs.mkdirSync(path.join(nativesDir, sub), { recursive: true });
    }
  }

  for (const nj of nativeJars) {
    if (!fs.existsSync(nj.file)) continue;
    let zip;
    try { zip = new AdmZip(nj.file); } catch (e) { continue; }
    const exclude = (nj.extract && nj.extract.exclude) || ['META-INF/'];
    const entries = zip.getEntries();
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const name = entry.entryName;
      if (exclude.some((ex) => name.startsWith(ex))) continue;
      if (!isNativeFile(name)) continue;

      const base = path.basename(name);
      // 根目录：旧版 java.library.path 直接可用
      const flat = path.join(nativesDir, base);
      try {
        fs.mkdirSync(path.dirname(flat), { recursive: true });
        fs.writeFileSync(flat, entry.getData());
      } catch (e) { /* ignore */ }

      // 保留原始相对路径（部分库按目录结构查找）
      const nested = path.join(nativesDir, name);
      try {
        fs.mkdirSync(path.dirname(nested), { recursive: true });
        if (!fs.existsSync(nested)) fs.writeFileSync(nested, entry.getData());
      } catch (e) { /* ignore */ }

      // 新版：java 子目录供 -Djava.library.path 使用
      if (usesSubdirs) {
        const jdir = path.join(nativesDir, 'java', base);
        try {
          fs.mkdirSync(path.dirname(jdir), { recursive: true });
          if (!fs.existsSync(jdir)) fs.writeFileSync(jdir, entry.getData());
        } catch (e) { /* ignore */ }
      }
    }
  }
  return nativesDir;
}

/* ---------------- 参数处理 ---------------- */

function substitute(str, vars) {
  return str.replace(/\$\{([^}]+)\}/g, (m, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      const v = vars[key];
      return v === null || v === undefined ? '' : String(v);
    }
    return m;
  });
}

/**
 * 展开参数数组（处理 rules 与条件值）
 */
function expandArgs(list, features) {
  const out = [];
  for (const item of list || []) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    if (item.rules && !mojang.rulesAllow(item.rules, features)) continue;
    const values = Array.isArray(item.value) ? item.value : [item.value];
    for (const v of values) {
      if (typeof v === 'string') out.push(v);
    }
  }
  return out;
}

/**
 * 变量替换后清理参数：
 * 若某个值为空，则连同它前面的开关（如 --clientId）一起移除，
 * 否则 joptsimple 会因缺少必需参数而直接退出。
 */
function pruneArgs(list) {
  const out = [];
  for (const token of list) {
    if (token === '') {
      // 空值：丢弃，并移除紧随其前的开关
      const prev = out[out.length - 1];
      if (typeof prev === 'string' && prev.startsWith('-')) out.pop();
      continue;
    }
    out.push(token);
  }
  return out;
}

/**
 * 旧版 minecraftArguments 字符串解析
 */
function parseLegacyArgs(str) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    out.push(m[1] !== undefined ? m[1] : m[2]);
  }
  return out;
}

function buildClasspath(version, extra = []) {
  const { classpath } = mojang.collectLibraries(version, {});
  const jar = path.join(mojang.versionDir(version.id), `${version.id}.jar`);
  const sep = process.platform === 'win32' ? ';' : ':';
  const parts = [...extra, ...classpath];
  if (fs.existsSync(jar)) parts.push(jar);
  // 去重，保持顺序
  const seen = new Set();
  const uniq = parts.filter((p) => {
    if (seen.has(p)) return false;
    seen.add(p);
    return true;
  });
  return uniq.join(sep);
}

function authlibInjectorPath() {
  const p = path.join(P.cache, 'authlib-injector.jar');
  return fs.existsSync(p) ? p : null;
}

async function ensureAuthlibInjector() {
  const p = path.join(P.cache, 'authlib-injector.jar');
  if (fs.existsSync(p)) return p;
  const urls = [
    'https://github.com/yushijinhun/authlib-injector/releases/download/v1.2.8/authlib-injector-1.2.8.jar',
    'https://bmclapi2.bangbang93.com/maven/moe/yushi/authlib-injector/1.2.8/authlib-injector-1.2.8.jar',
  ];
  let lastErr;
  for (const u of urls) {
    try {
      await net.downloadFile(u, p, { retries: 2, timeout: 60000 });
      return p;
    } catch (e) { lastErr = e; }
  }
  throw new Error(`下载 authlib-injector 失败: ${lastErr && lastErr.message}`);
}

/**
 * 组装完整启动命令
 */
async function buildLaunchCommand(instance, opts = {}) {
  const settings = config.getSettings();
  const version = mojang.resolveVersion(instance.versionId);
  const gameDir = ensureInstance(instance.id);
  const nativesDir = path.join(gameDir, 'natives');

  const features = {
    is_demo_user: false,
    has_custom_resolution: !!(instance.width && instance.height),
    has_quick_plays_support: true,
    is_quick_play_singleplayer: !!opts.quickPlaySingleplayer,
    is_quick_play_multiplayer: !!opts.quickPlayMultiplayer,
    is_quick_play_realms: false,
  };

  // 账号
  const account = await accounts.resolveForLaunch(instance.accountId || opts.accountId || config.getSelectedAccountId());

  // 原生库
  const { nativeJars } = mojang.collectLibraries(version, features);
  extractNatives(nativeJars, nativesDir, version);

  // 类路径
  const classpath = buildClasspath(version);

  const vars = {
    auth_player_name: account.name,
    version_name: version.id,
    version_type: version.type || 'release',
    game_directory: gameDir,
    assets_root: P.assets,
    assets_index_name: (version.assetIndex && version.assetIndex.id) || version.assets || 'legacy',
    auth_uuid: account.uuid,
    uuid: account.uuid,
    auth_access_token: account.accessToken,
    accessToken: account.accessToken,
    auth_session: `token:${account.accessToken}:${account.uuid}`,
    auth_xuid: account.xuid || '',
    clientid: account.clientId || '',
    user_type: account.userType,
    user_properties: '{}',
    launcher_name: LAUNCHER_NAME,
    launcher_version: launcherVersion(),
    natives_directory: nativesDir,
    classpath,
    classpath_separator: process.platform === 'win32' ? ';' : ':',
    library_directory: P.libraries,
    primary_jar: path.join(mojang.versionDir(version.id), `${version.id}.jar`),
    resolution_width: instance.width || 854,
    resolution_height: instance.height || 480,
    quickPlayPath: opts.quickPlayPath || '',
    quickPlaySingleplayer: opts.quickPlaySingleplayer || '',
    quickPlayMultiplayer: opts.quickPlayMultiplayer || '',
    quickPlayRealms: '',
    game_assets: P.assets,
  };

  // 游戏参数
  let gameArgs;
  if (version.arguments && version.arguments.game) {
    gameArgs = expandArgs(version.arguments.game, features);
  } else if (version.minecraftArguments) {
    gameArgs = parseLegacyArgs(version.minecraftArguments);
  } else {
    gameArgs = ['--username', '${auth_player_name}', '--version', '${version_name}', '--gameDir', '${game_directory}',
      '--assetsDir', '${assets_root}', '--assetIndex', '${assets_index_name}', '--uuid', '${auth_uuid}',
      '--accessToken', '${auth_access_token}', '--userType', '${user_type}'];
  }

  // 附加：直接进服务器
  if (opts.server) {
    if (features.is_quick_play_multiplayer) {
      // 由 quickPlay 参数处理
    } else if (!gameArgs.includes('--server')) {
      gameArgs.push('--server', opts.server.host, '--port', String(opts.server.port || 25565));
    }
  }

  gameArgs = pruneArgs(gameArgs.map((a) => substitute(a, vars)));

  // 用户自定义游戏参数
  if (settings.gameArgs) {
    for (const a of settings.gameArgs.split(' ').filter(Boolean)) gameArgs.push(substitute(a, vars));
  }

  // JVM 参数
  const jvmArgs = [];
  const maxMem = instance.maxMemory || settings.maxMemory || 4096;
  const minMem = instance.minMemory || settings.minMemory || 1024;
  jvmArgs.push(`-Xmx${maxMem}M`);
  jvmArgs.push(`-Xms${Math.min(minMem, maxMem)}M`);

  if (version.arguments && version.arguments.jvm) {
    jvmArgs.push(...expandArgs(version.arguments.jvm, features));
  } else {
    jvmArgs.push('-Djava.library.path=${natives_directory}');
    jvmArgs.push('-Dminecraft.launcher.brand=${launcher_name}');
    jvmArgs.push('-Dminecraft.launcher.version=${launcher_version}');
    jvmArgs.push('-cp', '${classpath}');
  }

  if (settings.jvmArgs) {
    for (const a of settings.jvmArgs.split(' ').filter(Boolean)) jvmArgs.push(a);
  }

  // 第三方皮肤站：注入 authlib-injector
  if (account.type === 'yggdrasil' && account.apiRoot) {
    const agent = await ensureAuthlibInjector();
    jvmArgs.unshift(`-javaagent:${agent}=${account.apiRoot}`);
    jvmArgs.push('-Dauthlibinjector.noLogFile');
  }

  // 日志配置
  const logCfg = version.logging && version.logging.client;
  if (logCfg && logCfg.file) {
    const logFile = path.join(P.assets, 'log_configs', logCfg.file.id);
    if (fs.existsSync(logFile)) {
      jvmArgs.push(substitute(logCfg.argument, { path: logFile }));
    }
  }

  const finalJvm = pruneArgs(jvmArgs.map((a) => substitute(a, vars)));

  // 离线皮肤：把皮肤写进本地资源包（仅本机可见）
  applyOfflineSkin(instance, account);

  const javaInfo = await java.ensureJava(version, settings, opts.onProgress || (() => {}));

  return {
    java: javaInfo.path,
    javaInfo,
    jvmArgs: finalJvm,
    gameArgs,
    mainClass: version.mainClass || 'net.minecraft.client.main.Main',
    gameDir,
    version,
    account,
  };
}

/* ---------------- 离线皮肤 ---------------- */

/**
 * 为离线/第三方账号生成本地皮肤资源包，使其在单机与本机可见。
 */
function applyOfflineSkin(instance, account) {
  if (!instance.skinFile) return;
  const skinSrc = path.join(P.skins, instance.skinFile);
  if (!fs.existsSync(skinSrc)) return;
  const gameDir = ensureInstance(instance.id);
  const packDir = path.join(gameDir, 'skinpack');
  const assetsDir = path.join(packDir, 'assets', 'minecraft', 'textures', 'entity', 'player');
  try {
    fs.mkdirSync(path.join(assetsDir, 'wide'), { recursive: true });
    fs.mkdirSync(path.join(assetsDir, 'slim'), { recursive: true });
    const data = fs.readFileSync(skinSrc);
    // 覆盖两种模型的默认皮肤，游戏按账号模型选用
    fs.writeFileSync(path.join(assetsDir, 'wide', 'steve.png'), data);
    fs.writeFileSync(path.join(assetsDir, 'slim', 'alex.png'), data);

    const packMeta = {
      pack: {
        pack_format: 15,
        description: 'PixelCraft mc 本地皮肤（仅本机可见）',
      },
    };
    fs.writeFileSync(path.join(packDir, 'pack.mcmeta'), JSON.stringify(packMeta, null, 2), 'utf8');

    // 启用资源包
    const optionsFile = path.join(gameDir, 'options.txt');
    let content = fs.existsSync(optionsFile) ? fs.readFileSync(optionsFile, 'utf8') : '';
    const line = 'resourcePacks:["file/skinpack"]';
    if (/^resourcePacks:.*$/m.test(content)) {
      content = content.replace(/^resourcePacks:.*$/m, line);
    } else {
      content += `\n${line}\n`;
    }
    fs.writeFileSync(optionsFile, content, 'utf8');
  } catch (e) {
    console.error('应用离线皮肤失败', e.message);
  }
}

/* ---------------- 启动前预检 ---------------- */

/**
 * 启动前检查，返回 { ok, checks: [{ name, ok, level, message }] }
 */
async function preflight(instance) {
  const checks = [];
  const settings = config.getSettings();

  let version = null;
  try {
    version = mojang.resolveVersion(instance.versionId);
    checks.push({ name: '游戏版本', ok: true, level: 'info', message: `${version.id}` });
  } catch (e) {
    checks.push({
      name: '游戏版本',
      ok: false,
      level: 'error',
      message: `版本 ${instance.versionId} 未安装，请到「版本」页安装`,
    });
  }

  if (version) {
    const v = mojang.verifyVersion(instance.versionId);
    checks.push({
      name: '文件完整性',
      ok: v.ok,
      level: v.ok ? 'info' : 'error',
      message: v.ok
        ? `已校验 ${v.checked} 个文件`
        : `缺少 ${v.missing.length} 项：${v.missing.slice(0, 3).map((m) => m.name).join('、')}`,
      repairable: !v.ok,
    });
  }

  const accId = instance.accountId || config.getSelectedAccountId();
  const acc = config.getAccounts().find((a) => a.id === accId);
  checks.push({
    name: '账号',
    ok: !!acc,
    level: acc ? 'info' : 'error',
    message: acc ? `${acc.name}（${acc.type === 'microsoft' ? '正版' : acc.type === 'yggdrasil' ? '皮肤站' : '离线'}）` : '未选择账号，请到「账号」页添加',
  });

  if (settings.javaMode === 'custom') {
    const p = settings.javaPath;
    if (!p || !fs.existsSync(p)) {
      checks.push({ name: 'Java', ok: false, level: 'error', message: '手动指定的 Java 路径无效，请到「设置 → Java」重新选择' });
    } else {
      const info = await java.probeJava(p);
      checks.push({
        name: 'Java',
        ok: !!info,
        level: info ? 'info' : 'error',
        message: info ? `Java ${info.major}（${p}）` : '指定的文件不是有效的 Java',
      });
    }
  } else {
    const need = (version && version.javaVersion && version.javaVersion.majorVersion) || 8;
    checks.push({ name: 'Java', ok: true, level: 'info', message: `启动时自动匹配（该版本需要 Java ${need}+）` });
  }

  const maxMem = instance.maxMemory || settings.maxMemory || 4096;
  const totalMb = Math.floor(os.totalmem() / 1024 / 1024);
  if (maxMem < 1024) {
    checks.push({ name: '内存', ok: false, level: 'warn', message: `最大内存仅 ${maxMem} MB，建议不低于 2048 MB` });
  } else if (maxMem > totalMb * 0.85) {
    checks.push({ name: '内存', ok: false, level: 'warn', message: `最大内存 ${maxMem} MB 接近物理内存 ${totalMb} MB，可能启动失败` });
  } else {
    checks.push({ name: '内存', ok: true, level: 'info', message: `${maxMem} MB（物理内存 ${totalMb} MB）` });
  }

  try {
    const dir = ensureInstance(instance.id);
    fs.accessSync(dir, fs.constants.W_OK);
    checks.push({ name: '实例目录', ok: true, level: 'info', message: dir });
  } catch (e) {
    checks.push({ name: '实例目录', ok: false, level: 'error', message: `无法写入实例目录：${e.message}` });
  }

  return { ok: checks.every((c) => c.ok), checks };
}

/* ---------------- 进程管理 ---------------- */

let currentProcess = null;

function isRunning() {
  return !!currentProcess;
}

function killGame() {
  if (currentProcess) {
    try { currentProcess.kill(); } catch (e) { /* ignore */ }
    currentProcess = null;
  }
}

/**
 * 启动游戏进程
 */
async function launch(instance, opts = {}) {
  const cmd = await buildLaunchCommand(instance, opts);
  const args = [...cmd.jvmArgs, cmd.mainClass, ...cmd.gameArgs];

  const child = spawn(cmd.java, args, {
    cwd: cmd.gameDir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });
  currentProcess = child;

  // 日志：内存缓冲 + 落盘，用于退出后分析
  const logLines = [];
  let logFile = null;
  let logStream = null;
  try {
    fs.mkdirSync(P.logs, { recursive: true });
    logFile = path.join(P.logs, `game-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    logStream = fs.createWriteStream(logFile, { flags: 'w' });
  } catch (e) { /* 日志落盘失败不影响启动 */ }

  const emit = opts.onLog || (() => {});
  const push = (entry) => {
    emit(entry);
    logLines.push(entry.text);
    if (logLines.length > 6000) logLines.splice(0, 2000);
    if (logStream) {
      try { logStream.write(entry.text.endsWith('\n') ? entry.text : entry.text + '\n'); } catch (e) { /* ignore */ }
    }
  };

  push({ type: 'info', text: `[启动器] Java: ${cmd.java}` });
  push({ type: 'info', text: `[启动器] 版本: ${cmd.version.id}  账号: ${cmd.account.name}` });
  if (cmd.javaInfo && cmd.javaInfo.warning) push({ type: 'warn', text: `[启动器] ${cmd.javaInfo.warning}` });

  child.stdout.on('data', (d) => push({ type: 'stdout', text: d.toString('utf8') }));
  child.stderr.on('data', (d) => push({ type: 'stderr', text: d.toString('utf8') }));
  child.on('error', (e) => push({ type: 'error', text: `[启动器] 进程错误: ${e.message}` }));
  child.on('close', (code) => {
    currentProcess = null;
    push({ type: 'exit', text: `[启动器] 游戏已退出 (code=${code})`, code });
    if (logStream) { try { logStream.end(); } catch (e) { /* ignore */ } }

    const text = logLines.join('');
    let analysis = diagnose.analyzeLog(text);
    // 崩溃报告文件里通常有更完整的信息
    if (analysis.crashReport && fs.existsSync(analysis.crashReport)) {
      try {
        const report = fs.readFileSync(analysis.crashReport, 'utf8');
        analysis = diagnose.analyzeLog(`${text}\n${report}`);
      } catch (e) { /* ignore */ }
    }
    const settings = config.getSettings();
    const diagnostics = diagnose.buildDiagnostics({
      launcherVersion: launcherVersion(),
      instance,
      java: cmd.javaInfo || { path: cmd.java },
      account: { name: cmd.account.name, type: cmd.account.type },
      memory: { min: instance.minMemory || settings.minMemory || 1024, max: instance.maxMemory || settings.maxMemory || 4096 },
      gameDir: cmd.gameDir,
      exitCode: code,
      analysis,
      logTail: logLines.slice(-60).join('').trim(),
    });

    if (opts.onExit) opts.onExit({ code, analysis, diagnostics, logFile });
  });

  return { pid: child.pid, cmd: { java: cmd.java, args } };
}

module.exports = {
  buildLaunchCommand,
  launch,
  preflight,
  killGame,
  isRunning,
  extractNatives,
  buildClasspath,
  expandArgs,
  substitute,
  ensureAuthlibInjector,
};
