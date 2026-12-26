/* 应用入口：路由、全局状态、事件订阅 */
(function () {
  'use strict';
  const { $, h, call, toast, state, setStatus, setProgress, trackTask, updateTask, endTask } = window.Core;

  let currentPage = 'home';

  function go(page) {
    currentPage = page;
    document.querySelectorAll('.nav-item').forEach((b) => {
      b.classList.toggle('active', b.dataset.page === page);
    });
    document.querySelectorAll('.page').forEach((p) => {
      p.classList.toggle('active', p.id === `page-${page}`);
    });
    const mod = window.Pages[page];
    if (mod) {
      if (mod.onShow) mod.onShow();
      else mod.render();
    }
  }

  function renderAccountChip() {
    const acc = state.selectedAccount;
    const nameEl = $('#account-name');
    const typeEl = $('#account-type');
    const avatarEl = $('#account-avatar');
    if (!nameEl || !typeEl || !avatarEl) return;
    if (!acc) {
      nameEl.textContent = '未登录';
      typeEl.textContent = '点击添加账号';
      window.Core.setAvatar(avatarEl, null);
      return;
    }
    nameEl.textContent = acc.name;
    typeEl.textContent = { offline: '离线档案', microsoft: '微软正版', yggdrasil: '皮肤站' }[acc.type] || acc.type;
    window.Core.setAvatar(avatarEl, acc.name);
  }

  async function refreshAll() {
    try {
      const [settings, instances, sel, accData, installed, appInfo, gd] = await Promise.all([
        call(window.api.settings.get),
        call(window.api.instances.list),
        call(window.api.instances.selected),
        call(window.api.accounts.list),
        call(window.api.versions.installed),
        call(window.api.app.info),
        call(window.api.gamedirs.list),
      ]);
      state.settings = settings;
      state.instances = instances;
      state.selectedInstance = sel;
      state.accounts = accData.accounts;
      state.selectedAccount = accData.accounts.find((a) => a.id === accData.selected) || null;
      state.installedVersions = installed;
      state.appInfo = appInfo;
      state.gameDirs = gd.dirs;
      state.activeGameDirId = gd.activeId;

      // 主题：色板 + 明暗模式
      window.Core.applyTheme(settings.theme || {});

      const running = await call(window.api.game.running);
      state.gameRunning = running;

      const mirrorLabel = $('#mirror-label');
      if (mirrorLabel) mirrorLabel.textContent = settings.mirror === 'bmclapi' ? 'BMCLAPI 镜像' : '官方源';
      const verLabel = $('#version-label');
      if (verLabel) verLabel.textContent = appInfo ? `v${appInfo.version}` : '';

      renderAccountChip();
      const mod = window.Pages[currentPage];
      if (mod) mod.render();
    } catch (e) {
      console.error(e);
      toast(`加载失败：${e.message}`, 'error');
    }
  }

  /** 切换当前游戏目录（实例列表随之切换） */
  async function switchGameDir(id) {
    try {
      await call(window.api.gamedirs.activate, id);
      await refreshAll();
      const dir = (state.gameDirs || []).find((d) => d.id === id);
      toast(`已切换到游戏目录「${dir ? dir.name : id}」`, 'success', 2600);
    } catch (e) {
      toast(`切换失败：${e.message}`, 'error');
      await refreshAll();
    }
  }

  /** 深浅色快速切换 */
  async function toggleThemeMode() {
    const theme = state.settings.theme || {};
    const mode = theme.mode === 'light' ? 'dark' : 'light';
    const next = { color: theme.color || '#4c8dff', mode };
    window.Core.applyTheme(next);
    state.settings.theme = next;
    await call(window.api.settings.update, { theme: next });
    toast(mode === 'light' ? '已切换到浅色外观' : '已切换到深色外观', 'success', 2000);
    if (window.Pages.settings) window.Pages.settings.render();
  }

  /** 导出诊断包（反馈问题时使用） */
  async function exportBundle() {
    try {
      const res = await call(window.api.support.bundle);
      if (!res) return;
      toast(`诊断包已生成（${window.Core.formatBytes(res.size)}，${res.entries} 项）`, 'success', 6000, {
        label: '打开位置',
        onClick: () => window.api.app.reveal(res.file),
      });
    } catch (e) {
      toast(`导出失败：${e.message}`, 'error', 6000);
    }
  }

  function setupWindowButtons() {
    $('#btn-min').onclick = () => window.api.win.minimize();
    $('#btn-max').onclick = () => window.api.win.maximize();
    $('#btn-close').onclick = () => window.api.win.close();
  }

  function setupNav() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => go(btn.dataset.page));
    });
    const chip = $('#account-chip');
    if (chip) chip.addEventListener('click', () => go('accounts'));
  }

  function setupEvents() {
    window.api.on.taskProgress((p) => {
      trackTask(p.taskId, p.text || '处理中');
      updateTask(p.taskId, p);
      if (p.stage === 'done') {
        setTimeout(() => endTask(p.taskId), 600);
      }
    });

    window.api.on.taskLog((p) => {
      if (window.Pages.home) window.Pages.home.appendLog({ type: 'info', text: p.text });
    });

    window.api.on.gameLog((entry) => {
      if (window.Pages.home) window.Pages.home.appendLog(entry);
    });

    window.api.on.gameExit((p) => {
      state.gameRunning = false;
      const code = p && p.code !== undefined ? p.code : 0;
      const analysis = p && p.analysis ? p.analysis : null;
      const abnormal = code !== 0 || (analysis && (analysis.crashed || analysis.hasError));
      toast(abnormal ? `游戏异常退出（退出码 ${code}）` : `游戏已退出（退出码 ${code}）`, abnormal ? 'warn' : 'info', 5000);
      if (window.Pages.home) window.Pages.home.onGameExit(p || { code });
    });

    window.api.on.tcEvent((ev) => {
      if (window.Pages.multiplayer) window.Pages.multiplayer.onTcEvent(ev);
    });

    window.api.on.etEvent((ev) => {
      if (window.Pages.multiplayer) window.Pages.multiplayer.onEtEvent(ev);
    });

    window.api.on.authTick(() => {
      setStatus('等待微软授权…', true);
    });
  }

  async function init() {
    setupWindowButtons();
    setupNav();
    setupEvents();
    window.Widgets.init();
    setStatus('正在加载…', true);
    await refreshAll();
    setStatus('就绪');
    go('home');
  }

  window.App = { go, refreshAll, switchGameDir, toggleThemeMode, exportBundle };

  window.addEventListener('DOMContentLoaded', () => {
    init().catch((e) => {
      console.error(e);
      toast(`初始化失败：${e.message}`, 'error', 8000);
    });
  });
})();
