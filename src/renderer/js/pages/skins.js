/* 皮肤页：搜索玩家皮肤、历史皮肤、本地皮肤库、应用到账号 */
(function () {
  'use strict';
  const { h, clear, call, toast, state, formatDate } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let profile = null;
  let history = null;
  let library = [];
  let featured = [];
  let searching = false;

  async function loadLibrary() {
    library = await call(window.api.skins.list);
  }

  async function render() {
    root = document.getElementById('page-skins');
    clear(root);

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '皮肤'),
        h('div', { class: 'page-desc' }, '搜索任意正版玩家的皮肤、查看历史皮肤、导入本地 PNG，并应用到你的账号'),
      ),
      h('div', { class: 'row' },
        h('button', {
          class: 'btn',
          onclick: async () => {
            try {
              const file = await call(window.api.skins.import);
              if (file) {
                toast('皮肤已导入', 'success');
                await loadLibrary();
                render();
              }
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '导入本地 PNG'),
      ),
    ));

    /* ---- 搜索 ---- */
    const searchCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '搜索玩家皮肤'),
      h('div', { class: 'row-wrap' },
        h('div', { class: 'grow', style: { minWidth: '220px' } },
          h('input', {
            type: 'text',
            id: 'skin-query',
            placeholder: '输入正版玩家名或 UUID',
            onkeydown: (e) => { if (e.key === 'Enter') doSearch(); },
          }),
        ),
        h('button', { class: 'btn btn-primary', onclick: () => doSearch() }, '搜索'),
        h('button', { class: 'btn btn-ghost', onclick: loadHistory, disabled: !profile }, '查看历史皮肤'),
      ),
    );
    if (featured.length) {
      searchCard.appendChild(h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
        h('span', { style: { fontSize: '12px', color: 'var(--text-mute)' } }, '试试：'),
        featured.slice(0, 10).map((name) => h('button', {
          class: 'btn btn-sm',
          onclick: () => {
            const input = document.getElementById('skin-query');
            if (input) input.value = name;
            doSearch(name);
          },
        }, name)),
      ));
    }
    root.appendChild(searchCard);

    if (searching) {
      root.appendChild(h('div', { class: 'skeleton', style: { height: '160px', marginBottom: '14px' } }));
    } else if (profile) {
      root.appendChild(renderProfile());
    }

    if (history && history.skins && history.skins.length) {
      const card = h('div', { class: 'card' },
        h('div', { class: 'card-title' }, `${history.name} 的历史皮肤`, h('span', { class: 'card-sub' }, `${history.skins.length} 款`)),
      );
      const grid = h('div', { class: 'skin-grid' });
      history.skins.forEach((s) => {
        grid.appendChild(h('div', { class: 'skin-card', onclick: () => downloadSkin(s.url, `${history.name}-skin`) },
          h('img', { class: 'skin-preview', src: `https://mineskin.eu/isobody/${history.uuid || history.name}/160.png`, loading: 'lazy' }),
          h('div', { class: 'skin-name' }, s.slim ? '纤细模型' : '经典模型'),
          h('div', { class: 'skin-sub' }, `最后使用 ${formatDate(s.lastSeen)}`),
        ));
      });
      card.appendChild(grid);
      root.appendChild(card);
    }

    /* ---- 本地皮肤库 ---- */
    const libCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '我的皮肤库', h('span', { class: 'card-sub' }, `${library.length} 款`)),
    );
    if (!library.length) {
      libCard.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty-title' }, '皮肤库是空的'),
        h('div', {}, '搜索玩家皮肤下载，或导入本地 PNG（64×64 / 64×32 / 128×128）'),
      ));
    } else {
      const grid = h('div', { class: 'skin-grid' });
      library.forEach((s) => {
        grid.appendChild(h('div', { class: 'skin-card' },
          h('img', { class: 'skin-preview', src: `file://${s.path.replace(/\\/g, '/')}`, loading: 'lazy' }),
          h('div', { class: 'skin-name' }, s.file.replace(/\.png$/, '').slice(0, 20)),
          h('div', { class: 'skin-sub' }, `${s.width}×${s.height} · ${formatDate(new Date(s.mtime))}`),
          h('div', { class: 'row', style: { marginTop: '8px', justifyContent: 'center' } },
            h('button', { class: 'btn btn-sm btn-primary', onclick: () => openApply(s) }, '应用'),
            h('button', {
              class: 'btn btn-sm btn-danger',
              onclick: async () => {
                await call(window.api.skins.delete, s.file);
                toast('已删除', 'success');
                await loadLibrary();
                render();
              },
            }, '删除'),
          ),
        ));
      });
      libCard.appendChild(grid);
    }
    root.appendChild(libCard);
  }

  function renderProfile() {
    const p = profile;
    return h('div', { class: 'card' },
      h('div', { class: 'row', style: { gap: '18px', alignItems: 'flex-start' } },
        h('img', {
          src: `https://mineskin.eu/body/${p.uuid || p.name}/256.png`,
          style: { width: '130px', height: '200px', objectFit: 'contain', imageRendering: 'pixelated', background: 'var(--bg-3)', borderRadius: '10px' },
        }),
        h('div', { class: 'grow' },
          h('div', { style: { fontSize: '18px', fontWeight: 700 } }, p.name),
          h('div', { class: 'mono', style: { fontSize: '12px', color: 'var(--text-mute)', marginTop: '4px' } }, p.uuid),
          h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
            h('span', { class: 'tag tag-blue' }, p.model === 'slim' ? '纤细模型（Alex）' : '经典模型（Steve）'),
            p.cape ? h('span', { class: 'tag tag-amber' }, '有披风') : null,
          ),
          h('div', { class: 'row-wrap', style: { marginTop: '14px' } },
            h('button', {
              class: 'btn btn-primary',
              onclick: () => downloadSkin(p.skinUrl || `https://mineskin.eu/skin/${p.uuid || p.name}.png`, p.name),
            }, '下载皮肤'),
            h('button', { class: 'btn', onclick: loadHistory }, '历史皮肤'),
            h('button', {
              class: 'btn btn-ghost',
              onclick: () => window.api.app.openExternal(`https://mineskin.eu/?name=${encodeURIComponent(p.name)}`),
            }, '在浏览器查看'),
          ),
          h('div', { class: 'field-hint', style: { marginTop: '12px' } },
            '下载后会进入「我的皮肤库」。正版账号可直接上传；离线/皮肤站账号会生成本地皮肤资源包（仅本机可见）。'),
        ),
      ),
    );
  }

  async function doSearch(name) {
    const input = document.getElementById('skin-query');
    const q = (name || (input ? input.value : '')).trim();
    if (!q) return toast('请输入玩家名', 'warn');
    searching = true;
    history = null;
    render();
    try {
      profile = await call(window.api.skins.lookup, q);
    } catch (e) {
      profile = null;
      toast(`未找到该玩家：${e.message}`, 'error', 5000);
    } finally {
      searching = false;
      render();
    }
  }

  async function loadHistory() {
    if (!profile) return;
    try {
      history = await call(window.api.skins.history, profile.uuid || profile.name);
      render();
    } catch (e) {
      toast(`获取历史失败：${e.message}`, 'error');
    }
  }

  async function downloadSkin(url, name) {
    try {
      const file = await call(window.api.skins.download, { url, name });
      toast('已下载到皮肤库', 'success');
      await loadLibrary();
      render();
    } catch (e) {
      toast(`下载失败：${e.message}`, 'error', 6000);
    }
  }

  function openApply(skin) {
    if (!state.accounts.length) return toast('请先添加账号', 'warn');
    const body = h('div', {});
    const sel = h('select', {},
      state.accounts.map((a) => h('option', { value: a.id },
        `${a.name}（${{ offline: '离线', microsoft: '正版', yggdrasil: '皮肤站' }[a.type] || a.type}）`)),
    );
    const modelSel = h('select', {},
      h('option', { value: 'classic' }, '经典模型（Steve，4 像素手臂）'),
      h('option', { value: 'slim' }, '纤细模型（Alex，3 像素手臂）'),
    );
    body.appendChild(h('div', { class: 'field' }, h('label', { class: 'field-label' }, '应用到账号'), sel));
    body.appendChild(h('div', { class: 'field' }, h('label', { class: 'field-label' }, '皮肤模型'), modelSel));
    body.appendChild(h('div', { class: 'field-hint' },
      '正版账号会通过 Mojang 官方接口上传；离线与皮肤站账号会生成本地资源包，在单机与本机可见。'));

    let close;
    const okBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        okBtn.disabled = true;
        try {
          const res = await call(window.api.skins.apply, {
            accountId: sel.value,
            file: skin.file,
            model: modelSel.value,
          });
          toast(res.message, 'success', 5000);
          close();
          await window.App.refreshAll();
        } catch (e) {
          toast(`应用失败：${e.message}`, 'error', 6000);
        } finally {
          okBtn.disabled = false;
        }
      },
    }, '应用');

    close = window.Core.openModal({
      title: '应用皮肤',
      body,
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消'), okBtn],
      width: 480,
    });
  }

  window.Pages.skins = {
    render,
    async onShow() {
      try {
        featured = await call(window.api.skins.featured);
        await loadLibrary();
      } catch (e) { /* ignore */ }
      render();
    },
  };
})();
