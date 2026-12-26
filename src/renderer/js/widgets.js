/* 全局小组件：任务中心、命令面板（Ctrl+K）、快捷键 */
(function () {
  'use strict';
  const { h, clear, toast, state } = window.Core;

  /* ================= 任务中心 ================= */

  const STATUS_TEXT = { running: '进行中', done: '完成', error: '失败', cancelled: '已取消' };
  let taskList = [];
  /** 任务日志（主进程通过 task:log 推送），按任务分组，最多保留 300 行 */
  const taskLogs = new Map();
  const expandedLogs = new Set();

  function appendTaskLog(taskId, text) {
    if (!taskId || !text) return;
    let lines = taskLogs.get(taskId);
    if (!lines) {
      lines = [];
      taskLogs.set(taskId, lines);
    }
    for (const line of String(text).split(/\r?\n/)) {
      if (line.trim()) lines.push(line);
    }
    if (lines.length > 300) lines.splice(0, lines.length - 300);
  }

  function taskPanelEl() { return document.getElementById('task-panel'); }

  function renderTasks() {
    const listEl = document.getElementById('task-list');
    const badge = document.getElementById('task-badge');
    const btn = document.getElementById('btn-tasks');
    const btnText = document.getElementById('task-btn-text');
    if (!listEl) return;

    const running = taskList.filter((t) => t.status === 'running');
    if (badge) {
      badge.hidden = running.length === 0;
      badge.textContent = String(running.length);
    }
    if (btn) btn.classList.toggle('busy', running.length > 0);
    if (btnText) btnText.textContent = running.length ? `${running.length} 个任务` : '任务';
    const icon = btn && btn.querySelector('.task-btn-icon');
    if (icon) icon.classList.toggle('spin', running.length > 0);

    clear(listEl);
    if (!taskList.length) {
      listEl.appendChild(h('div', { class: 'field-hint', style: { textAlign: 'center', padding: '18px 0' } }, '暂时没有任务'));
      return;
    }

    const fmt = window.Core.formatBytes;
    taskList.forEach((t) => {
      const useBytes = t.bytesTotal > 0;
      const pct = useBytes
        ? Math.min(100, (t.bytesDone / t.bytesTotal) * 100)
        : (t.total ? Math.min(100, (t.done / t.total) * 100) : (t.status === 'done' ? 100 : 0));
      const sizeText = useBytes
        ? `${fmt(t.bytesDone)} / ${fmt(t.bytesTotal)}`
        : (t.total ? `${t.done} / ${t.total}` : '');
      const logs = taskLogs.get(t.id) || [];
      const expanded = expandedLogs.has(t.id);
      const shown = expanded ? logs.slice(-60) : logs.slice(-2);

      listEl.appendChild(h('div', { class: `task-item ${t.status}` },
        h('div', { class: 'task-item-top' },
          h('span', {}, t.title),
          h('span', { class: 'spacer' }),
          h('span', { class: 'task-status' }, STATUS_TEXT[t.status] || t.status),
          t.status === 'running' && t.cancelable
            ? h('button', {
              class: 'btn btn-sm btn-danger',
              onclick: async () => {
                await window.api.tasks.cancel(t.id);
                toast('已请求取消', 'info');
              },
            }, '取消')
            : null,
        ),
        h('div', { class: 'task-item-text' }, t.error ? `错误：${t.error}` : (t.text || '')),
        sizeText ? h('div', { class: 'task-item-size' }, sizeText) : null,
        h('div', { class: 'task-item-bar' }, h('div', { class: 'task-item-fill', style: { width: `${pct}%` } })),
        logs.length
          ? h('div', { class: 'task-item-log' },
            h('div', {
              class: 'task-log-toggle',
              onclick: () => {
                if (expandedLogs.has(t.id)) expandedLogs.delete(t.id);
                else expandedLogs.add(t.id);
                renderTasks();
              },
            }, expanded ? `收起日志（${logs.length} 行）` : `展开日志（${logs.length} 行）`),
            shown.length ? h('pre', { class: 'task-log-body' }, shown.join('\n')) : null,
          )
          : null,
      ));
    });
  }

  function toggleTasks(force) {
    const panel = taskPanelEl();
    if (!panel) return;
    panel.hidden = force === undefined ? !panel.hidden : !force;
  }

  function setupTasks() {
    const btn = document.getElementById('btn-tasks');
    if (btn) btn.addEventListener('click', () => toggleTasks());
    const closeBtn = document.getElementById('task-close');
    if (closeBtn) closeBtn.addEventListener('click', () => toggleTasks(false));
    const clearBtn = document.getElementById('task-clear');
    if (clearBtn) clearBtn.addEventListener('click', () => window.api.tasks.clear());

    window.api.on.tasksChanged((list) => {
      taskList = list || [];
      // 已结束的任务清理日志缓存，避免无限增长
      const alive = new Set(taskList.map((t) => t.id));
      for (const id of [...taskLogs.keys()]) {
        if (!alive.has(id)) {
          taskLogs.delete(id);
          expandedLogs.delete(id);
        }
      }
      renderTasks();
    });
    window.api.on.taskLog((p) => {
      if (!p || !p.taskId) return;
      appendTaskLog(p.taskId, p.text);
      const panel = taskPanelEl();
      if (panel && !panel.hidden) renderTasks();
    });
    window.api.tasks.list().then((res) => {
      if (res && res.ok) {
        taskList = res.data || [];
        renderTasks();
      }
    }).catch(() => {});
  }

  /* ================= 命令面板 ================= */

  let paletteItems = [];
  let activeIndex = 0;

  const PAGES = [
    { id: 'home', title: '启动', icon: '▶' },
    { id: 'versions', title: '版本', icon: '☰' },
    { id: 'resources', title: '资源中心', icon: '★' },
    { id: 'worlds', title: '存档', icon: '🗂' },
    { id: 'multiplayer', title: '联机', icon: '⚛' },
    { id: 'skins', title: '皮肤', icon: '☼' },
    { id: 'accounts', title: '账号', icon: '☻' },
    { id: 'settings', title: '设置', icon: '⚙' },
  ];

  function buildItems() {
    const items = [];
    PAGES.forEach((p) => {
      items.push({
        title: `前往「${p.title}」`,
        sub: '页面',
        icon: p.icon,
        run: () => window.App.go(p.id),
      });
    });

    (state.instances || []).forEach((inst) => {
      items.push({
        title: `选择实例：${inst.name}`,
        sub: window.Core.instanceMeta(inst),
        icon: window.Core.loaderIcon(inst.loader),
        run: async () => {
          await window.Core.call(window.api.instances.select, inst.id);
          await window.App.refreshAll();
          window.App.go('home');
        },
      });
    });

    (state.gameDirs || []).forEach((d) => {
      if (d.active) return;
      items.push({
        title: `切换游戏目录：${d.name}`,
        sub: d.path,
        icon: '📁',
        run: () => window.App.switchGameDir(d.id),
      });
    });

    (state.installedVersions || []).slice(0, 30).forEach((v) => {
      items.push({
        title: `版本：${v.id}`,
        sub: v.type,
        icon: '📦',
        run: () => window.App.go('versions'),
      });
    });

    items.push({
      title: '启动游戏',
      sub: 'Ctrl+L',
      icon: '🚀',
      run: () => window.Pages.home && window.Pages.home.launchSelected && window.Pages.home.launchSelected(),
    });
    items.push({
      title: '安装新版本',
      sub: '版本页',
      icon: '⬇',
      run: () => window.App.go('versions'),
    });
    items.push({
      title: '导入整合包（.mrpack）',
      sub: '版本页',
      icon: '📥',
      run: () => {
        window.App.go('versions');
        if (window.Pages.versions && window.Pages.versions.openImport) window.Pages.versions.openImport();
      },
    });
    items.push({
      title: '打开游戏目录',
      sub: '文件管理器',
      icon: '📁',
      run: () => state.appInfo && window.api.app.openPath(state.appInfo.paths.root),
    });
    items.push({
      title: '打开当前游戏目录',
      sub: '实例所在目录',
      icon: '📂',
      run: () => state.appInfo && state.appInfo.paths.gameDir
        && window.api.app.openPath(state.appInfo.paths.gameDir),
    });
    items.push({
      title: '管理游戏目录',
      sub: '设置页',
      icon: '🗂',
      run: () => window.App.go('settings'),
    });
    items.push({
      title: '检测模组冲突',
      sub: '资源中心',
      icon: '🩺',
      run: () => window.App.go('resources'),
    });
    items.push({
      title: '检查模组更新',
      sub: '资源中心',
      icon: '⬆',
      run: () => {
        if (window.Pages.resources && window.Pages.resources.checkUpdates) window.Pages.resources.checkUpdates();
        else window.App.go('resources');
      },
    });
    items.push({
      title: '备份当前实例的所有世界',
      sub: '存档',
      icon: '🗂',
      run: () => window.Pages.worlds && window.Pages.worlds.backupAll(),
    });
    items.push({
      title: '打开截图画廊',
      sub: '存档',
      icon: '🖼',
      run: () => window.Pages.worlds && window.Pages.worlds.openShots(),
    });
    items.push({
      title: '导出诊断包',
      sub: '反馈问题用',
      icon: '🧰',
      run: () => window.App.exportBundle && window.App.exportBundle(),
    });
    items.push({
      title: '切换深色 / 浅色外观',
      sub: '外观',
      icon: '🌓',
      run: () => window.App.toggleThemeMode && window.App.toggleThemeMode(),
    });
    return items;
  }

  function filterItems(q) {
    const query = String(q || '').trim().toLowerCase();
    const all = buildItems();
    if (!query) return all.slice(0, 12);
    return all.filter((it) => `${it.title} ${it.sub || ''}`.toLowerCase().includes(query)).slice(0, 20);
  }

  function renderPalette() {
    const listEl = document.getElementById('palette-list');
    if (!listEl) return;
    clear(listEl);
    if (!paletteItems.length) {
      listEl.appendChild(h('div', { class: 'field-hint', style: { textAlign: 'center', padding: '18px 0' } }, '没有匹配的结果'));
      return;
    }
    paletteItems.forEach((it, idx) => {
      listEl.appendChild(h('div', {
        class: `palette-item ${idx === activeIndex ? 'active' : ''}`,
        onmouseenter: () => { activeIndex = idx; renderPalette(); },
        onclick: () => runItem(idx),
      },
        h('span', { class: 'palette-item-icon' }, it.icon || '•'),
        h('span', { class: 'palette-item-title' }, it.title),
        it.sub ? h('span', { class: 'palette-item-sub' }, it.sub) : null,
      ));
    });
  }

  function runItem(idx) {
    const it = paletteItems[idx];
    if (!it) return;
    closePalette();
    try {
      const r = it.run();
      if (r && typeof r.catch === 'function') r.catch((e) => toast(e.message, 'error'));
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function openPalette() {
    const backdrop = document.getElementById('palette-backdrop');
    const input = document.getElementById('palette-input');
    if (!backdrop || !input) return;
    backdrop.hidden = false;
    input.value = '';
    paletteItems = filterItems('');
    activeIndex = 0;
    renderPalette();
    setTimeout(() => input.focus(), 10);
  }

  function closePalette() {
    const backdrop = document.getElementById('palette-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  function setupPalette() {
    const trigger = document.getElementById('omni-trigger');
    if (trigger) trigger.addEventListener('click', openPalette);

    const backdrop = document.getElementById('palette-backdrop');
    if (backdrop) backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closePalette(); });

    const input = document.getElementById('palette-input');
    if (!input) return;
    input.addEventListener('input', () => {
      paletteItems = filterItems(input.value);
      activeIndex = 0;
      renderPalette();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = Math.min(paletteItems.length - 1, activeIndex + 1);
        renderPalette();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = Math.max(0, activeIndex - 1);
        renderPalette();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runItem(activeIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePalette();
      }
    });
  }

  /* ================= 快捷键 ================= */

  function setupShortcuts() {
    document.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && key === 'k') {
        e.preventDefault();
        const backdrop = document.getElementById('palette-backdrop');
        if (backdrop && !backdrop.hidden) closePalette();
        else openPalette();
        return;
      }
      if (e.key === 'Escape') {
        const backdrop = document.getElementById('palette-backdrop');
        if (backdrop && !backdrop.hidden) {
          closePalette();
          return;
        }
        const modal = document.getElementById('modal-backdrop');
        if (modal && !modal.hidden) window.Core.closeModal();
        return;
      }
      if (ctrl && key === 'l') {
        e.preventDefault();
        if (window.Pages.home && window.Pages.home.launchSelected) window.Pages.home.launchSelected();
        return;
      }
      if (ctrl && /^[1-8]$/.test(key)) {
        e.preventDefault();
        const page = PAGES[Number(key) - 1];
        if (page) window.App.go(page.id);
      }
    });
  }

  window.Widgets = {
    init() {
      setupTasks();
      setupPalette();
      setupShortcuts();
    },
    openPalette,
    closePalette,
    toggleTasks,
  };
})();
