/* 渲染进程公共工具 */
(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /** 元素工厂：h('div', {class:'x', onclick: fn}, child, 'text') */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k in el && k !== 'list') {
          try { el[k] = v; } catch (e) { el.setAttribute(k, v); }
        } else el.setAttribute(k, v);
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(typeof c === 'object' && c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  /** 调用主进程 API，自动解包与抛错 */
  async function call(fn, ...args) {
    const res = await fn(...args);
    if (!res) throw new Error('无响应');
    if (res.ok) return res.data;
    const err = new Error(res.error || '操作失败');
    err.code = res.code;
    err.aborted = !!res.aborted;
    throw err;
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatNumber(n) {
    if (n === null || n === undefined) return '-';
    if (n >= 1e8) return (n / 1e8).toFixed(1) + ' 亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
    return String(n);
  }

  function formatDate(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function formatDuration(ms) {
    if (!ms || ms < 0) return '-';
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} 秒`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} 分 ${s % 60} 秒`;
    return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
  }

  function formatDateTime(value) {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /**
   * 增量渲染长列表：先渲染一批，滚动到底自动追加，避免一次性创建上千个节点。
   * pagedList(items, (item) => el, { batch: 60, className: 'list' })
   */
  function pagedList(items, renderItem, opts = {}) {
    const { batch = 60, className = 'list' } = opts;
    const wrap = h('div', {});
    const listEl = h('div', { class: className });
    wrap.appendChild(listEl);
    if (!items.length) return wrap;

    let shown = 0;
    const loadMore = () => {
      const slice = items.slice(shown, shown + batch);
      slice.forEach((it) => {
        const el = renderItem(it);
        if (el) listEl.appendChild(el);
      });
      shown += slice.length;
      return shown < items.length;
    };

    let hasMore = loadMore();
    if (!hasMore) return wrap;

    const sentinel = h('div', { class: 'pager' },
      h('button', {
        class: 'btn btn-sm btn-ghost',
        onclick: () => {
          hasMore = loadMore();
          if (!hasMore) sentinel.remove();
        },
      }, `加载更多（已显示 ${shown}/${items.length}）`),
    );
    wrap.appendChild(sentinel);

    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        hasMore = loadMore();
        if (!hasMore) {
          io.disconnect();
          sentinel.remove();
        } else {
          sentinel.firstChild.textContent = `加载更多（已显示 ${shown}/${items.length}）`;
        }
      }, { rootMargin: '240px' });
      io.observe(sentinel);
    }
    return wrap;
  }

  /** 复制到剪贴板并提示 */
  async function copy(text, tip = '已复制到剪贴板') {
    await call(window.api.app.copy, text);
    if (tip) toast(tip, 'success', 1800);
  }

  function toast(message, type = 'info', duration = 3600, action = null) {
    const container = $('#toast-container');
    // 独立任务窗口没有 toast 容器，提示退化为控制台输出
    if (!container) {
      console.log(`[${type}] ${message}`);
      return;
    }
    const el = h('div', { class: `toast ${type}` }, h('span', {}, message));
    if (action && action.label) {
      el.appendChild(h('span', {
        class: 'toast-action',
        onclick: () => { el.remove(); action.onClick(); },
      }, action.label));
    }
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .25s';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  /* ---------- 弹窗 ---------- */
  let modalCleanup = null;

  function openModal({ title, body, footer, width, onClose }) {
    const backdrop = $('#modal-backdrop');
    $('#modal-title').textContent = title || '';
    const bodyEl = $('#modal-body');
    clear(bodyEl);
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else if (body) bodyEl.appendChild(body);

    const footerEl = $('#modal-footer');
    clear(footerEl);
    if (footer) {
      (Array.isArray(footer) ? footer : [footer]).forEach((f) => footerEl.appendChild(f));
      footerEl.style.display = 'flex';
    } else {
      footerEl.style.display = 'none';
    }

    const modal = $('#modal');
    modal.style.width = width ? `min(${width}px, 94vw)` : '';
    backdrop.hidden = false;

    const close = () => {
      backdrop.hidden = true;
      if (onClose) onClose();
      modalCleanup = null;
    };
    modalCleanup = close;
    $('#modal-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
    return close;
  }

  function closeModal() {
    if (modalCleanup) modalCleanup();
  }

  function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', danger = false, extra }) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      const body = h('div', { style: { lineHeight: '1.75', color: 'var(--text-dim)', whiteSpace: 'pre-wrap' } }, message);
      if (extra) body.appendChild(extra);
      const close = openModal({
        title,
        body,
        footer: [
          // 先给结果再关闭：close() 会触发 onClose，避免被当成"取消"
          h('button', { class: 'btn', onclick: () => { done(false); close(); } }, cancelText),
          h('button', {
            class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
            onclick: () => { done(true); close(); },
          }, confirmText),
        ],
        width: 480,
        // 点 ×、点遮罩或按 Esc 关闭时也要有结果，否则调用方会一直等下去
        onClose: () => done(false),
      });
    });
  }

  /* ---------- 小组件 ---------- */

  /** 开关：switchEl(checked, onChange, label) */
  function switchEl(checked, onChange, label) {
    const input = h('input', { type: 'checkbox', checked: !!checked });
    input.addEventListener('change', () => onChange && onChange(input.checked));
    return h('label', { class: 'switch' }, input, h('span', { class: 'switch-track' }), label ? h('span', {}, label) : null);
  }

  /** 复选框行 */
  function checkRow(checked, onChange, label) {
    const input = h('input', { type: 'checkbox', checked: !!checked });
    input.addEventListener('change', () => onChange && onChange(input.checked));
    return h('label', { class: 'check-row' }, input, h('span', {}, label));
  }

  /** 空状态：icon 传图标名（见 icons.js），旧 emoji 也能兼容 */
  function emptyState({ icon = 'box', title, desc, action }) {
    const name = window.Icons.LEGACY_EMOJI[icon] || icon;
    return h('div', { class: 'empty' },
      h('div', { class: 'empty-icon' }, window.Icons.el(name, 26)),
      h('div', { class: 'empty-title' }, title),
      desc ? h('div', {}, desc) : null,
      action ? h('div', { style: { marginTop: '14px' } }, action) : null,
    );
  }

  function kv(k, v) {
    return h('div', { class: 'kv' },
      h('span', { class: 'kv-key' }, k),
      h('span', { class: 'kv-val mono' }, v),
    );
  }

  const LOADER_NAME = { vanilla: '原版', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' };

  function loaderLabel(loader) {
    return LOADER_NAME[loader] || loader;
  }
  /** 返回加载器图标元素 */
  function loaderIcon(loader, size = 16) {
    return window.Icons.el(window.Icons.LOADER_ICON[loader] || 'box', size);
  }
  function accountTypeLabel(t) {
    return { offline: '离线', microsoft: '正版', yggdrasil: '皮肤站' }[t] || t;
  }

  /** 实例摘要：1.21.1 · Fabric 0.16.0 */
  function instanceMeta(inst) {
    const parts = [inst.mcVersion || inst.versionId];
    if (inst.loader && inst.loader !== 'vanilla') {
      parts.push(`${loaderLabel(inst.loader)}${inst.loaderVersion ? ' ' + inst.loaderVersion : ''}`);
    }
    return parts.join(' · ');
  }

  /** 实例目录类型 */
  const DIR_MODE_LABEL = { isolated: '独立目录', shared: '共用目录', custom: '自定义目录' };
  function dirModeLabel(mode) {
    return DIR_MODE_LABEL[mode] || mode || '';
  }

  /** 按基准路径的风格拼接子路径（仅用于界面预览） */
  function joinPath(base, name) {
    const b = String(base || '');
    const sep = b.includes('\\') ? '\\' : '/';
    return `${b.replace(/[\\/]+$/, '')}${sep}${name}`;
  }

  /* ---------- 主题 ---------- */
  const THEME_PRESETS = [
    { id: 'blue',   name: '蓝',   color: '#4c8dff' },
    { id: 'green',  name: '绿',   color: '#2fbf71' },
    { id: 'purple', name: '紫',   color: '#8b5cf6' },
    { id: 'orange', name: '橙',   color: '#f59e0b' },
    { id: 'red',    name: '红',   color: '#ef4444' },
    { id: 'gray',   name: '灰',   color: '#64748b' },
  ];

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(r, g, b) {
    const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
  }

  /** 相对亮度（WCAG） */
  function luminance(rgb) {
    const f = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }

  /** 按主题色明度决定按钮上的文字用黑还是白，保证可读 */
  function onColorFor(rgb) {
    return luminance(rgb) > 0.42 ? '#10131a' : '#ffffff';
  }

  function applyTheme(theme = {}) {
    const rootEl = document.documentElement;
    const color = theme.color || THEME_PRESETS[0].color;
    const rgb = hexToRgb(color) || [76, 141, 255];
    const hover = rgbToHex(rgb[0] + (255 - rgb[0]) * 0.22, rgb[1] + (255 - rgb[1]) * 0.22, rgb[2] + (255 - rgb[2]) * 0.22);

    rootEl.style.setProperty('--primary', color);
    rootEl.style.setProperty('--primary-hover', hover);
    rootEl.style.setProperty('--primary-rgb', rgb.join(', '));
    rootEl.style.setProperty('--primary-dim', `rgba(${rgb.join(', ')}, 0.14)`);
    rootEl.style.setProperty('--on-primary', onColorFor(rgb));
    rootEl.setAttribute('data-theme', theme.mode === 'light' ? 'light' : 'dark');
  }

  /* ---------- 全局状态 ---------- */
  const state = {
    settings: {},
    instances: [],
    selectedInstance: null,
    accounts: [],
    selectedAccount: null,
    installedVersions: [],
    remoteVersions: [],
    gameDirs: [],
    activeGameDirId: null,
    gameRunning: false,
    appInfo: null,
  };

  const listeners = {};
  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
  }
  function emit(evt, payload) {
    (listeners[evt] || []).forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(e); }
    });
  }

  /* ---------- 状态栏 ---------- */
  function setStatus(text, busy) {
    const el = $('#status-text');
    if (el) el.textContent = text;
    const dot = $('#status-dot');
    if (dot) dot.classList.toggle('busy', !!busy);
  }

  function setProgress(pct, label) {
    const wrap = $('#global-progress');
    if (pct === null || pct === undefined) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const v = Math.max(0, Math.min(100, pct));
    $('#progress-fill').style.width = `${v}%`;
    $('#progress-label').textContent = label || `${v.toFixed(0)}%`;
  }

  const tasks = new Map();
  function trackTask(taskId, label) {
    if (!tasks.has(taskId)) tasks.set(taskId, { label, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 });
    else tasks.get(taskId).label = label;
  }
  function updateTask(taskId, p) {
    const t = tasks.get(taskId);
    if (!t) return;
    t.done = p.done || 0;
    t.total = p.total || 0;
    t.bytesDone = p.bytesDone || 0;
    t.bytesTotal = p.bytesTotal || 0;
    t.text = p.text || t.label;
    // 有字节进度时优先用它，下载大文件时进度条也会动
    const pct = t.bytesTotal > 0
      ? (t.bytesDone / t.bytesTotal) * 100
      : (t.total ? (t.done / t.total) * 100 : 0);
    const size = t.bytesTotal > 0 ? ` · ${formatBytes(t.bytesDone)} / ${formatBytes(t.bytesTotal)}` : ` (${t.done}/${t.total})`;
    setProgress(pct, `${t.text || t.label} ${pct.toFixed(0)}%`);
    setStatus(`${t.text || t.label}${size}`, true);
  }
  function endTask(taskId) {
    tasks.delete(taskId);
    if (tasks.size === 0) {
      setProgress(null);
      setStatus('就绪');
    }
  }

  /* ---------- 头像 ---------- */
  function avatarUrl(account) {
    if (!account) return null;
    return `https://mineskin.eu/helm/${encodeURIComponent(account.name)}/64.png`;
  }

  /** 加载头像；失败时回退为首字母 */
  function setAvatar(el, name) {
    if (!el) return;
    el.style.backgroundImage = '';
    el.textContent = String(name || '?').slice(0, 1).toUpperCase();
    if (!name) return;
    const url = `https://mineskin.eu/helm/${encodeURIComponent(name)}/64.png`;
    const img = new Image();
    img.onload = () => {
      el.style.backgroundImage = `url(${url})`;
      el.textContent = '';
    };
    img.onerror = () => {};
    img.src = url;
  }

  window.Core = {
    $, $$, h, clear, call, escapeHtml,
    formatBytes, formatNumber, formatDate, formatDateTime, formatDuration,
    copy, toast, openModal, closeModal, confirmDialog,
    switchEl, checkRow, emptyState, kv, pagedList,
    LOADER_NAME, loaderLabel, loaderIcon, accountTypeLabel, instanceMeta,
    DIR_MODE_LABEL, dirModeLabel, joinPath,
    state, on, emit,
    setStatus, setProgress, trackTask, updateTask, endTask,
    avatarUrl, setAvatar,
    THEME_PRESETS, applyTheme, hexToRgb,
  };
})();
