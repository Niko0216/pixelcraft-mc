/* 图标：统一用线性 SVG，替代 emoji。
   约定：24 网格、1.6 描边、round 端点，颜色跟随 currentColor。 */
(function () {
  'use strict';

  const P = {
    /* 导航 */
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    layers: '<path d="M12 3l9 4.5-9 4.5-9-4.5z"/><path d="M3 12l9 4.5 9-4.5"/><path d="M3 16.5L12 21l9-4.5"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h3.6l2 2.4H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.4-3.6 4.2-5.5 7.5-5.5s6.1 1.9 7.5 5.5"/>',
    userCircle: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9.5" r="3"/><path d="M6.3 19c1.3-2.7 3.4-4 5.7-4s4.4 1.3 5.7 4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',

    /* 加载器与版本类型 */
    leaf: '<path d="M5 19c0-8 5-13 15-14 0 10-5 15-13 15"/><path d="M5 19l7-7"/>',
    spool: '<path d="M12 3v18"/><path d="M5 7h14"/><path d="M5 17h14"/><path d="M5 7c0 3 3 3 3 5s-3 2-3 5"/><path d="M19 7c0 3-3 3-3 5s3 2 3 5"/>',
    anvil: '<path d="M4 8h13l3 3-3 1v3H7v-3l-3-1z"/><path d="M7 18h10"/><path d="M9 15v3"/><path d="M15 15v3"/>',
    flame: '<path d="M12 3c1 3.5 5 5.5 5 10.5A5.5 5.5 0 0 1 6.5 14c0-2 1-3 2-4 .3 2 1 3 2 3 0-3.5-.5-6.5 1.5-10z"/>',
    box: '<path d="M3.5 7.5L12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5L12 12l8.5-4.5"/><path d="M12 12v9"/>',
    flask: '<path d="M9.5 3v6.2L4.6 18a2 2 0 0 0 1.7 3h11.4a2 2 0 0 0 1.7-3l-4.9-8.8V3"/><path d="M8 3h8"/><path d="M7 15h10"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.4 2"/>',

    /* 资源类型 */
    puzzle: '<path d="M9.5 4.5a1.5 1.5 0 0 1 3 0V6h3a1 1 0 0 1 1 1v3h1.5a1.5 1.5 0 0 1 0 3H16.5v3a1 1 0 0 1-1 1h-3v-1.5a1.5 1.5 0 0 0-3 0V17h-3a1 1 0 0 1-1-1v-3H4a1 1 0 0 1 0-2h1.5V7a1 1 0 0 1 1-1h3z"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1 0 1.7-.8 1.7-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.7 1.7-1.7H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="11" cy="7.5" r="1"/><circle cx="15.5" cy="9" r="1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>',
    scroll: '<path d="M6 4h10a2 2 0 0 1 2 2v12a2 2 0 0 0 2 2H8a2 2 0 0 1-2-2z"/><path d="M9 9h6M9 13h6"/>',
    jar: '<path d="M7 4h10v3H7z"/><path d="M6.5 7h11l1 12a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z"/><path d="M6.8 12h10.4"/>',
    shader: '<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.4l6-.8z"/>',

    /* 通用动作 */
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>',
    download: '<path d="M12 3.5v12"/><path d="M7.5 11l4.5 4.5 4.5-4.5"/><path d="M4 19.5h16"/>',
    upload: '<path d="M12 15.5v-12"/><path d="M7.5 8l4.5-4.5L16.5 8"/><path d="M4 19.5h16"/>',
    import: '<path d="M12 3.5v10"/><path d="M8 9.5l4 4 4-4"/><path d="M4 15v3.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V15"/>',
    image: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 15.5l-5-5-9 9"/>',
    alert: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4"/><path d="M12 17h.01"/>',
    check: '<path d="M4.5 12.5l5 5 10-11"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 4.5v15M4.5 12h15"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4.5h-4.5"/>',
    trash: '<path d="M4.5 6.5h15"/><path d="M9 6.5V4.5h6v2"/><path d="M6.5 6.5l1 12a2 2 0 0 0 2 1.8h5a2 2 0 0 0 2-1.8l1-12"/>',
    edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M14.5 6.5l3 3"/>',
    copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 5.5H6a2 2 0 0 0-2 2v9.5"/>',
    external: '<path d="M14 4.5h5.5V10"/><path d="M19.5 4.5L11 13"/><path d="M18 14v4.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2h4.5"/>',
    folderOpen: '<path d="M3 7a2 2 0 0 1 2-2h3.6l2 2.4H19a2 2 0 0 1 2 2v1.6H3z"/><path d="M3 9h18l-1.6 8.4a2 2 0 0 1-2 1.6H6.6a2 2 0 0 1-2-1.6z"/>',
    heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>',
    stethoscope: '<path d="M6 4v5a4 4 0 0 0 8 0V4"/><path d="M10 13v2.5a4 4 0 0 0 8 0V13"/><circle cx="18" cy="11.5" r="2"/>',
    toolbox: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v2"/><path d="M3 13h18"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
    server: '<rect x="3.5" y="4.5" width="17" height="6" rx="1.5"/><rect x="3.5" y="13.5" width="17" height="6" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    crown: '<path d="M4 18h16"/><path d="M4.5 15l-1.5-8 5 4 4-6.5 4 6.5 5-4-1.5 8z"/>',
    brick: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M3 12h18M9 5v7M15 12v7"/>',
    save: '<path d="M5 4h11l3 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 4v4h7V4"/><path d="M7.5 20v-6h9v6"/>',
    windows: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18"/>',
    tasks: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4 6.5l1.2 1.2L7.5 5.2"/><path d="M4 12l1.2 1.2L7.5 10.7"/>',
    pin: '<path d="M12 21v-7"/><path d="M7 14h10l-1.5-3.5V5h-7v5.5z"/>',
  };

  /** 返回 SVG 字符串；name 不存在时返回空串 */
  function svg(name, size = 16) {
    const body = P[name];
    if (!body) return '';
    return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  /** 返回 SVG 元素，可直接传给 h() */
  function el(name, size = 16) {
    const wrap = document.createElement('span');
    wrap.className = 'ico-wrap';
    wrap.innerHTML = svg(name, size);
    return wrap.firstChild;
  }

  /* ---- 语义映射：把原来的 emoji 换成图标名 ---- */
  const LOADER_ICON = {
    vanilla: 'leaf', fabric: 'spool', quilt: 'spool',
    forge: 'anvil', neoforge: 'flame', pack: 'box',
  };

  /** 资源类型 → 图标 */
  const RES_TYPE_ICON = {
    mod: 'puzzle', resourcepack: 'palette', shader: 'sun', datapack: 'scroll',
  };

  /** 版本类型 → 图标 */
  const VERSION_TYPE_ICON = { release: 'leaf', snapshot: 'flask', old_beta: 'clock', old_alpha: 'clock' };

  /** 旧配置里的 emoji 图标 → 新图标名 */
  const LEGACY_EMOJI = {
    '🌿': 'leaf', '📦': 'box', '⚔': 'anvil', '🔥': 'flame', '🧵': 'spool', '🧶': 'spool',
    '💎': 'shader', '🧪': 'flask', '🏰': 'brick', '🚀': 'play', '🐉': 'flame', '⭐': 'shader',
    '🧩': 'puzzle', '🎨': 'palette', '✨': 'sun', '📜': 'scroll', '🔍': 'search', '🫙': 'jar',
    '🗂': 'folder', '🖼': 'image', '🧱': 'brick', '🌍': 'globe', '📥': 'import', '🩺': 'stethoscope',
    '🧰': 'toolbox', '🌓': 'moon', '👑': 'crown', '🙂': 'user', '🖥': 'server', '🕰': 'clock',
    '📁': 'folder', '📂': 'folderOpen', '⬇': 'download', '⬆': 'upload', '⚠': 'alert',
    '✓': 'check', '✕': 'close', '✗': 'close', '▶': 'play', '☰': 'layers', '★': 'grid',
    '⚛': 'globe', '☼': 'user', '☻': 'userCircle', '⚙': 'settings',
  };

  /** 实例图标名：兼容旧配置里的 emoji 和 'grass'/'pack' 关键字 */
  function instanceIconName(inst) {
    if (!inst) return 'box';
    const ic = inst.icon;
    if (ic) {
      if (LEGACY_EMOJI[ic]) return LEGACY_EMOJI[ic];
      if (ic === 'grass') return 'leaf';
      if (ic === 'pack') return 'box';
      if (P[ic]) return ic;
    }
    return LOADER_ICON[inst.loader] || 'box';
  }

  window.Icons = {
    svg, el, has: (n) => !!P[n],
    LOADER_ICON, RES_TYPE_ICON, VERSION_TYPE_ICON, LEGACY_EMOJI,
    instanceIconName,
  };

  /** 把 HTML 里带 data-ico 的占位元素填成 SVG */
  function hydrate(root) {
    (root || document).querySelectorAll('[data-ico]').forEach((node) => {
      if (node.dataset.icoDone) return;
      const name = node.dataset.ico;
      if (!P[name]) return;
      node.innerHTML = svg(name, Number(node.dataset.icoSize) || 16);
      node.dataset.icoDone = '1';
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => hydrate());
  } else {
    hydrate();
  }

  window.Icons.hydrate = hydrate;
})();
