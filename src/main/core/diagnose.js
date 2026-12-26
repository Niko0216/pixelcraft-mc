'use strict';
/**
 * 崩溃日志分析 + 诊断信息生成。
 * 纯规则匹配，不依赖外部服务。
 */
const os = require('os');

const RULES = [
  {
    id: 'oom',
    level: 'error',
    title: '内存不足',
    test: /OutOfMemoryError|Could not reserve enough space|Invalid maximum heap size|GC overhead limit exceeded|insufficient memory/i,
    advice: '到「设置 → 内存与启动参数」把最大内存调大（建议 4096 MB 以上），并关闭其他占用内存的程序。',
  },
  {
    id: 'java-version',
    level: 'error',
    title: 'Java 版本不匹配',
    test: /UnsupportedClassVersionError|class file version \d+\.\d|has been compiled by a more recent version|requires Java \d+|UnsupportedClassVersionError/i,
    advice: '该游戏版本需要更高版本的 Java。到「设置 → Java」点「重新检测全部」，或切回「自动」让启动器下载对应运行时。',
  },
  {
    id: 'mod-conflict',
    level: 'error',
    title: '模组冲突或缺少前置',
    test: /ModResolutionException|Incompatible mod set|ModLoadingException|Failed to load mod|Mixin apply failed|MixinApplyError|Mod resolution encountered an incompatible mod set/i,
    advice: '到「资源中心 → 已安装 → 检测模组」查看重复模组与缺失的前置依赖，禁用或补齐后重试。',
  },
  {
    id: 'missing-class',
    level: 'warn',
    title: '缺少依赖类库',
    test: /NoClassDefFoundError|ClassNotFoundException/i,
    advice: '通常是某个模组缺少前置或版本不匹配。检测模组依赖，或更新/移除最近安装的模组。',
  },
  {
    id: 'gfx',
    level: 'error',
    title: '显卡 / OpenGL 初始化失败',
    test: /Failed to create window|Could not initialize GLFW|Pixel Format Not Accelerated|GLFW error|Unable to create a context|EXCEPTION_ACCESS_VIOLATION.*gl/i,
    advice: '更新显卡驱动；笔记本请确认使用独立显卡运行；也可尝试在启动参数里降低分辨率。',
  },
  {
    id: 'auth',
    level: 'error',
    title: '账号认证失败',
    test: /Failed to verify authentication|Invalid session|AuthenticationException|Access token is invalid|登录失败|身份验证失败/i,
    advice: '到「账号」页重新登录；正版账号可点「刷新令牌」，离线账号请确认名称合法。',
  },
  {
    id: 'net',
    level: 'warn',
    title: '网络连接异常',
    test: /UnknownHostException|ConnectException|Connection reset|SocketTimeoutException|Read timed out|Network is unreachable/i,
    advice: '检查网络与代理设置；下载慢可到「设置 → 下载」切换到 BMCLAPI 镜像。',
  },
  {
    id: 'file-lock',
    level: 'warn',
    title: '文件被占用或无权限',
    test: /Access is denied|拒绝访问|being used by another process|FileSystemException|Failed to access/i,
    advice: '关闭正在运行的游戏实例，或把启动器加入杀毒软件白名单后重试。',
  },
  {
    id: 'native',
    level: 'error',
    title: '原生库加载失败',
    test: /UnsatisfiedLinkError|no lwjgl|failed to load library|Couldn't load shared library/i,
    advice: '删除实例目录下的 natives 文件夹后重新启动；仍失败请重新安装该游戏版本。',
  },
  {
    id: 'jvm-crash',
    level: 'error',
    title: 'Java 虚拟机崩溃',
    test: /A fatal error has been detected by the Java Runtime Environment|EXCEPTION_ACCESS_VIOLATION|SIGSEGV/i,
    advice: '多为驱动或模组问题。尝试禁用全部模组后启动，若正常再逐个排查。',
  },
];

/** 分析日志文本，返回结构化结论 */
function analyzeLog(text) {
  const log = String(text || '');
  const issues = [];
  for (const rule of RULES) {
    const m = log.match(rule.test);
    if (!m) continue;
    // 抓取命中行作为证据
    let evidence = '';
    const idx = log.search(rule.test);
    if (idx >= 0) {
      const lineStart = log.lastIndexOf('\n', idx) + 1;
      const lineEnd = log.indexOf('\n', idx);
      evidence = log.slice(lineStart, lineEnd < 0 ? log.length : lineEnd).trim().slice(0, 240);
    }
    issues.push({ id: rule.id, level: rule.level, title: rule.title, advice: rule.advice, evidence });
  }

  // 崩溃原因（"The game crashed whilst ..."）
  let headline = null;
  const crashed = /The game crashed whilst|---- Minecraft Crash Report ----/.test(log);
  const whilst = log.match(/The game crashed whilst ([^\n]+)/);
  if (whilst) headline = whilst[1].trim().slice(0, 200);

  // 崩溃报告路径
  let crashReport = null;
  const rep = log.match(/Crash report saved to:\s*([^\r\n]+)/);
  if (rep) crashReport = rep[1].trim();

  return {
    crashed,
    headline,
    crashReport,
    issues,
    hasError: issues.some((i) => i.level === 'error'),
  };
}

/** 生成可一键复制的诊断文本 */
function buildDiagnostics(ctx = {}) {
  const lines = [];
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  lines.push('PixelCraft mc 诊断信息');
  lines.push(`时间：${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`);
  if (ctx.launcherVersion) lines.push(`启动器版本：${ctx.launcherVersion}`);
  lines.push(`系统：${process.platform} ${process.arch} ${os.release()}`);
  if (ctx.instance) {
    lines.push(`实例：${ctx.instance.name}（${ctx.instance.versionId}${ctx.instance.loader && ctx.instance.loader !== 'vanilla' ? ' · ' + ctx.instance.loader + (ctx.instance.loaderVersion ? ' ' + ctx.instance.loaderVersion : '') : ''}）`);
  }
  if (ctx.java) lines.push(`Java：${ctx.java.path}${ctx.java.major ? `（Java ${ctx.java.major}）` : ''}`);
  if (ctx.account) lines.push(`账号：${ctx.account.name}（${ctx.account.type}）`);
  if (ctx.memory) lines.push(`内存：${ctx.memory.min} MB ~ ${ctx.memory.max} MB`);
  if (ctx.gameDir) lines.push(`游戏目录：${ctx.gameDir}`);
  if (ctx.exitCode !== undefined && ctx.exitCode !== null) lines.push(`退出码：${ctx.exitCode}`);

  if (ctx.analysis) {
    const a = ctx.analysis;
    if (a.headline) lines.push(`崩溃原因：${a.headline}`);
    if (a.issues && a.issues.length) {
      lines.push('---- 识别到的问题 ----');
      a.issues.forEach((i) => lines.push(`[${i.level === 'error' ? '错误' : '警告'}] ${i.title}：${i.advice}`));
    }
    if (a.crashReport) lines.push(`崩溃报告：${a.crashReport}`);
  }

  if (ctx.logTail) {
    lines.push('---- 日志末尾 ----');
    lines.push(ctx.logTail);
  }
  return lines.join('\n');
}

module.exports = { analyzeLog, buildDiagnostics, RULES };
