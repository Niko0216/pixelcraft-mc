/* 全局小组件：任务中心、命令面板（Ctrl+K）、快捷键 */
(function () {
  'use strict';
  const { h, clear, toast, state } = window.Core;

  /* ================= 任务中心 ================= */

  function taskPanelEl() { return document.getElementById('task-panel'); }

  function paintTaskButton(list) {
    const badge = document.getElementById('task-badge');
    const btn = document.getElementById('btn-tasks');
    const running = (list || []).filter((t) => t.status === 'running');
    if (badge) {
      badge.hidden = running.length === 0;
      badge.textContent = String(running.length);
    }
    if (btn) btn.classList.toggle('busy', running.length > 0);
    const icon = btn && btn.querySelector('.task-btn-icon');
    if (icon) icon.classList.toggle('spin', running.length > 0);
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
    const popBtn = document.getElementById('task-popout');
    if (popBtn) {
      popBtn.addEventListener('click', async () => {
        try {
          await window.Core.call(window.api.tasks.openWindow);
          toggleTasks(false);
        } catch (e) { toast(e.message, 'error'); }
      });
    }

    const listEl = document.getElementById('task-list');
    if (listEl) {
      window.TaskView.register(listEl, { maxActive: 5, maxDone: 5, onRender: paintTaskButton });
    }
    window.TaskView.subscribe();
  }

  /* ================= 命令面板 ================= */

  let paletteItems = [];
  let activeIndex = 0;

  const PAGES = [
    { id: 'home', title: '启动', icon: 'play' },
    { id: 'versions', title: '版本', icon: 'layers' },
    { id: 'resources', title: '资源中心', icon: 'grid' },
    { id: 'worlds', title: '存档', icon: 'folder' },
    { id: 'multiplayer', title: '联机', icon: 'globe' },
    { id: 'skins', title: '皮肤', icon: 'user' },
    { id: 'accounts', title: '账号', icon: 'userCircle' },
    { id: 'settings', title: '设置', icon: 'settings' },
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
        icon: window.Icons.LOADER_ICON[inst.loader] || 'box',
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
        icon: 'folder',
        run: () => window.App.switchGameDir(d.id),
      });
    });

    (state.installedVersions || []).slice(0, 30).forEach((v) => {
      items.push({
        title: `版本：${v.id}`,
        sub: v.type,
        icon: 'box',
        run: () => window.App.go('versions'),
      });
    });

    items.push({
      title: '启动游戏',
      sub: 'Ctrl+L',
      icon: 'play',
      run: () => window.Pages.home && window.Pages.home.launchSelected && window.Pages.home.launchSelected(),
    });
    items.push({
      title: '安装新版本',
      sub: '版本页',
      icon: 'download',
      run: () => window.App.go('versions'),
    });
    items.push({
      title: '导入整合包（.mrpack）',
      sub: '版本页',
      icon: 'import',
      run: () => {
        window.App.go('versions');
        if (window.Pages.versions && window.Pages.versions.openImport) window.Pages.versions.openImport();
      },
    });
    items.push({
      title: '打开游戏目录',
      sub: '文件管理器',
      icon: 'folder',
      run: () => state.appInfo && window.api.app.openPath(state.appInfo.paths.root),
    });
    items.push({
      title: '打开当前游戏目录',
      sub: '实例所在目录',
      icon: 'folderOpen',
      run: () => state.appInfo && state.appInfo.paths.gameDir
        && window.api.app.openPath(state.appInfo.paths.gameDir),
    });
    items.push({
      title: '管理游戏目录',
      sub: '设置页',
      icon: 'folder',
      run: () => window.App.go('settings'),
    });
    items.push({
      title: '检测模组冲突',
      sub: '资源中心',
      icon: 'stethoscope',
      run: () => window.App.go('resources'),
    });
    items.push({
      title: '检查模组更新',
      sub: '资源中心',
      icon: 'upload',
      run: () => {
        if (window.Pages.resources && window.Pages.resources.checkUpdates) window.Pages.resources.checkUpdates();
        else window.App.go('resources');
      },
    });
    items.push({
      title: '备份当前实例的所有世界',
      sub: '存档',
      icon: 'folder',
      run: () => window.Pages.worlds && window.Pages.worlds.backupAll(),
    });
    items.push({
      title: '打开截图画廊',
      sub: '存档',
      icon: 'image',
      run: () => window.Pages.worlds && window.Pages.worlds.openShots(),
    });
    items.push({
      title: '导出诊断包',
      sub: '反馈问题用',
      icon: 'toolbox',
      run: () => window.App.exportBundle && window.App.exportBundle(),
    });
    items.push({
      title: '切换深色 / 浅色外观',
      sub: '外观',
      icon: 'moon',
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
        h('span', { class: 'palette-item-icon' }, window.Icons.el(it.icon || 'pin', 15)),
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
