/* 存档页：世界备份与恢复、截图画廊 */
(function () {
  'use strict';
  const {
    h, clear, call, toast, state, formatBytes, formatDateTime, emptyState,
    confirmDialog, openModal, switchEl, instanceMeta, pagedList,
  } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let tab = 'worlds';   // worlds | shots
  let worldFilter = ''; // 只看某个世界的备份

  const KIND_LABEL = { manual: '手动', auto: '自动', 'pre-restore': '恢复前' };
  const KIND_TAG = { manual: 'tag-blue', auto: 'tag', 'pre-restore': 'tag-amber' };

  function inst() {
    return state.selectedInstance;
  }

  function isActive() {
    const el = document.getElementById('page-worlds');
    return !!el && el.classList.contains('active');
  }

  async function render() {
    root = document.getElementById('page-worlds');
    if (!root) return;
    clear(root);

    root.appendChild(header());

    const i = inst();
    if (!i) {
      root.appendChild(emptyState({
        icon: 'brick',
        title: '还没有实例',
        desc: '先到「版本」页创建实例并进入游戏，这里才会出现世界与截图',
        action: h('button', { class: 'btn btn-primary', onclick: () => window.App.go('versions') }, '去创建实例'),
      }));
      return;
    }

    root.appendChild(h('div', { class: 'tabs' },
      h('button', {
        class: `tab ${tab === 'worlds' ? 'active' : ''}`,
        onclick: () => { if (tab !== 'worlds') { tab = 'worlds'; render(); } },
      }, window.Icons.el('folder', 14), '世界备份'),
      h('button', {
        class: `tab ${tab === 'shots' ? 'active' : ''}`,
        onclick: () => { if (tab !== 'shots') { tab = 'shots'; render(); } },
      }, window.Icons.el('image', 14), '截图画廊'),
    ));

    if (tab === 'worlds') await renderWorlds(i);
    else await renderShots(i);
  }

  function header() {
    const sel = h('select', {
      style: { width: '280px' },
      onchange: async (e) => {
        try {
          await call(window.api.instances.select, e.target.value);
          worldFilter = '';
          await window.App.refreshAll();
        } catch (err) { toast(err.message, 'error'); }
      },
    }, (state.instances || []).map((i) => h('option', { value: i.id }, `${i.name}（${instanceMeta(i)}）`)));
    if (inst()) sel.value = inst().id;

    return h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '存档'),
      ),
      state.instances.length
        ? h('div', { class: 'row' },
          h('span', { class: 'field-label', style: { margin: 0 } }, '实例'),
          sel,
        )
        : null,
    );
  }

  /* ---------- 世界与备份 ---------- */

  async function renderWorlds(i) {
    const wrap = h('div', { id: 'worlds-wrap' }, h('div', { class: 'skeleton', style: { height: '90px' } }));
    root.appendChild(wrap);

    let worlds;
    let backups;
    try {
      [worlds, backups] = await Promise.all([
        call(window.api.worlds.list, { instanceId: i.id }),
        call(window.api.backups.list, { instanceId: i.id }),
      ]);
    } catch (e) {
      if (!document.body.contains(wrap)) return;
      clear(wrap);
      wrap.appendChild(emptyState({ icon: 'alert', title: '读取失败', desc: e.message }));
      return;
    }
    if (!document.body.contains(wrap)) return;
    clear(wrap);

    wrap.appendChild(autoBackupCard());

    const worldCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '世界',
        h('span', { class: 'card-sub' }, `${worlds.length} 个`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm', onclick: backupAll }, '备份全部'),
        h('button', { class: 'btn btn-sm', onclick: () => importBackup(i) }, '导入备份'),
        h('button', { class: 'btn btn-sm btn-ghost', onclick: () => call(window.api.backups.openDir, { instanceId: i.id }) }, '备份目录'),
      ),
    );
    if (!worlds.length) {
      worldCard.appendChild(emptyState({
        icon: 'globe',
        title: '这个实例还没有世界',
        desc: '进入游戏创建世界后，回到这里就能备份',
      }));
    } else {
      const list = h('div', { class: 'list' });
      worlds.forEach((w) => list.appendChild(worldRow(i, w)));
      worldCard.appendChild(list);
    }
    wrap.appendChild(worldCard);

    const shown = worldFilter ? backups.filter((b) => b.world === worldFilter) : backups;
    const backupCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '备份',
        h('span', { class: 'card-sub' }, `${shown.length} 份`),
        h('span', { class: 'spacer' }),
        worldFilter
          ? h('button', {
            class: 'btn btn-sm btn-ghost',
            onclick: () => { worldFilter = ''; render(); },
          }, `只看「${worldFilter}」×`)
          : null,
      ),
    );
    if (!shown.length) {
      backupCard.appendChild(h('div', { class: 'field-hint' }, '还没有备份。点世界右侧的「备份」创建第一份。'));
    } else {
      backupCard.appendChild(pagedList(shown, (b) => backupRow(i, b), { batch: 30 }));
    }
    wrap.appendChild(backupCard);
  }

  function autoBackupCard() {
    const s = state.settings || {};
    let auto = !!s.autoBackupBeforeLaunch;
    const keep = h('input', {
      type: 'number', min: 1, max: 50, value: s.backupKeep || 5, style: { width: '90px' },
    });

    return h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '自动备份'),
      h('div', { class: 'field' },
        switchEl(auto, (v) => { auto = v; }, '启动游戏前自动备份所有世界'),
        h('div', { class: 'field-hint' }, '开启后每次启动前都会把存档压缩一份；存档很大时启动会慢几秒到几十秒。自动备份只保留最近几份，手动备份不会被清理。'),
      ),
      h('div', { class: 'row' },
        h('span', { class: 'field-label', style: { margin: 0 } }, '每个世界保留的自动备份份数'),
        keep,
        h('button', {
          class: 'btn btn-sm btn-primary',
          onclick: async () => {
            const value = Math.max(1, Math.min(50, Number(keep.value) || 5));
            try {
              await call(window.api.settings.update, { autoBackupBeforeLaunch: auto, backupKeep: value });
              state.settings.autoBackupBeforeLaunch = auto;
              state.settings.backupKeep = value;
              toast('备份设置已保存', 'success');
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '保存'),
      ),
    );
  }

  function worldRow(i, w) {
    const active = worldFilter === w.name;
    return h('div', { class: 'list-item' + (active ? ' selected' : '') },
      h('div', { class: 'item-icon' }, window.Icons.el('globe', 18)),
      h('div', { class: 'item-main' },
        h('div', { class: 'item-title' },
          w.name,
          w.hasLevelDat ? null : h('span', { class: 'tag tag-amber' }, '缺少 level.dat'),
          w.backups ? h('span', { class: 'tag tag-green' }, `${w.backups} 份备份`) : null,
        ),
        h('div', { class: 'item-desc' },
          `${formatBytes(w.size)} · ${w.files} 个文件 · 最后游玩 ${formatDateTime(w.lastPlayed)}`),
      ),
      h('div', { class: 'item-meta' },
        h('button', {
          class: 'btn btn-sm btn-primary',
          disabled: !w.hasLevelDat,
          onclick: () => createBackup(i, w),
        }, '备份'),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => { worldFilter = active ? '' : w.name; render(); },
        }, active ? '查看全部' : '查看备份'),
        h('button', {
          class: 'btn btn-sm btn-ghost',
          onclick: () => call(window.api.app.openPath, w.path),
        }, '文件夹'),
      ),
    );
  }

  function backupRow(i, b) {
    return h('div', { class: 'list-item' },
      h('div', { class: 'item-icon' }, window.Icons.el('box', 18)),
      h('div', { class: 'item-main' },
        h('div', { class: 'item-title' },
          b.world || '未知世界',
          h('span', { class: `tag ${KIND_TAG[b.kind] || 'tag'}` }, KIND_LABEL[b.kind] || b.kind || '手动'),
          b.mcVersion ? h('span', { class: 'tag' }, b.mcVersion) : null,
        ),
        h('div', { class: 'item-desc' },
          `${formatDateTime(b.createdAt)} · ${formatBytes(b.zipSize || 0)}${b.note ? ` · ${b.note}` : ''}`),
      ),
      h('div', { class: 'item-meta' },
        h('button', { class: 'btn btn-sm btn-primary', onclick: () => restoreBackup(i, b) }, '恢复'),
        h('button', { class: 'btn btn-sm', onclick: () => exportBackup(i, b) }, '导出'),
        h('button', { class: 'btn btn-sm btn-danger', onclick: () => removeBackup(i, b) }, '删除'),
      ),
    );
  }

  function createBackup(i, w) {
    const note = h('input', { type: 'text', placeholder: '可选，例如：打凋灵之前' });
    let close;
    const okBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        okBtn.disabled = true;
        try {
          const res = await call(window.api.backups.create, {
            instanceId: i.id,
            world: w.name,
            note: note.value.trim(),
          });
          if (res.taskId) window.Core.trackTask(res.taskId, '备份');
          toast(`已备份「${w.name}」（${formatBytes(res.backup.zipSize)}）`, 'success', 4000);
          close();
          render();
        } catch (e) {
          toast(`备份失败：${e.message}`, 'error', 6000);
          okBtn.disabled = false;
        }
      },
    }, '开始备份');

    close = openModal({
      title: `备份世界 · ${w.name}`,
      body: h('div', {},
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '备注'), note),
        h('div', { class: 'field-hint' }, `世界大小约 ${formatBytes(w.size)}，备份会压缩成 zip 存到 backups 目录。`),
      ),
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消'), okBtn],
      width: 460,
    });
  }

  async function backupAll() {
    const i = inst();
    if (!i) return toast('请先选择实例', 'warn');
    let worlds;
    try {
      worlds = await call(window.api.worlds.list, { instanceId: i.id });
    } catch (e) {
      return toast(e.message, 'error');
    }
    const valid = worlds.filter((w) => w.hasLevelDat);
    if (!valid.length) return toast('没有可备份的世界', 'info');

    let ok = 0;
    for (const w of valid) {
      try {
        await call(window.api.backups.create, { instanceId: i.id, world: w.name, note: '一键备份' });
        ok++;
      } catch (e) {
        toast(`「${w.name}」备份失败：${e.message}`, 'error', 6000);
      }
    }
    toast(`已备份 ${ok}/${valid.length} 个世界`, ok === valid.length ? 'success' : 'warn', 4000);
    if (isActive()) render();
  }

  async function restoreBackup(i, b) {
    const ok = await confirmDialog({
      title: '恢复世界',
      message: `确定用 ${formatDateTime(b.createdAt)} 的备份恢复「${b.world}」吗？\n\n`
        + '当前世界会被覆盖；恢复前启动器会先给现有世界另存一份备份，以防万一。',
      confirmText: '恢复',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await call(window.api.backups.restore, { instanceId: i.id, file: b.file });
      toast(`已恢复到「${res.world}」（${res.files} 个文件）${res.preBackup ? '，原世界已另存备份' : ''}`, 'success', 5000);
      render();
    } catch (e) {
      toast(`恢复失败：${e.message}`, 'error', 6000);
    }
  }

  async function removeBackup(i, b) {
    const ok = await confirmDialog({
      title: '删除备份',
      message: `确定删除 ${formatDateTime(b.createdAt)} 的「${b.world}」备份吗？\n\n删除后无法恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await call(window.api.backups.remove, { instanceId: i.id, file: b.file });
      toast('备份已删除', 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function exportBackup(i, b) {
    try {
      const res = await call(window.api.backups.export, { instanceId: i.id, file: b.file });
      if (res) toast(`已导出：${res.file}`, 'success', 5000);
    } catch (e) { toast(`导出失败：${e.message}`, 'error'); }
  }

  async function importBackup(i) {
    try {
      const res = await call(window.api.backups.import, { instanceId: i.id });
      if (!res) return;
      toast(`已导入备份「${res.world}」`, 'success');
      render();
    } catch (e) { toast(`导入失败：${e.message}`, 'error', 6000); }
  }

  /* ---------- 截图画廊 ---------- */

  async function renderShots(i) {
    const wrap = h('div', { id: 'shots-wrap' }, h('div', { class: 'skeleton', style: { height: '160px' } }));
    root.appendChild(wrap);

    let data;
    try {
      data = await call(window.api.shots.list, { instanceId: i.id });
    } catch (e) {
      if (!document.body.contains(wrap)) return;
      clear(wrap);
      wrap.appendChild(emptyState({ icon: 'alert', title: '读取失败', desc: e.message }));
      return;
    }
    if (!document.body.contains(wrap)) return;
    clear(wrap);

    const items = data.items || [];
    const card = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '截图',
        h('span', { class: 'card-sub' }, `${items.length} 张`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm', onclick: () => call(window.api.shots.openDir, { instanceId: i.id }) }, '打开文件夹'),
        h('button', { class: 'btn btn-sm btn-ghost', onclick: () => render() }, '刷新'),
      ),
    );

    if (!items.length) {
      card.appendChild(emptyState({
        icon: 'image',
        title: '还没有截图',
        desc: '游戏里按 F2 截图，图片会出现在实例的 screenshots 文件夹',
      }));
    } else {
      card.appendChild(pagedList(items, (it) => shotCard(i, items, it), { batch: 48, className: 'shot-grid' }));
    }
    wrap.appendChild(card);
  }

  function shotCard(i, items, it) {
    return h('div', { class: 'shot-card', onclick: () => preview(i, items, it) },
      h('img', { class: 'shot-thumb', src: it.url, loading: 'lazy', alt: it.name }),
      h('div', { class: 'shot-meta' },
        h('div', { class: 'shot-name' }, it.name),
        h('div', { class: 'shot-sub' }, `${formatDateTime(it.mtime)} · ${formatBytes(it.size)}`),
      ),
    );
  }

  function preview(i, items, cur) {
    let index = Math.max(0, items.indexOf(cur));
    const img = h('img', { class: 'lightbox-img', src: cur.url, alt: cur.name });
    const caption = h('div', { class: 'lightbox-cap' });

    const paint = () => {
      const it = items[index];
      img.src = it.url;
      caption.textContent = `${it.name} · ${formatDateTime(it.mtime)} · ${formatBytes(it.size)}（${index + 1}/${items.length}）`;
    };
    const step = (d) => {
      index = (index + d + items.length) % items.length;
      paint();
    };
    paint();

    const onKey = (e) => {
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    };
    document.addEventListener('keydown', onKey);

    let close;
    close = openModal({
      title: '截图预览',
      body: h('div', { class: 'lightbox' }, img, caption),
      footer: [
        h('button', { class: 'btn btn-sm', onclick: () => step(-1) }, '‹ 上一张'),
        h('button', { class: 'btn btn-sm', onclick: () => step(1) }, '下一张 ›'),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => call(window.api.shots.reveal, { instanceId: i.id, name: items[index].name }),
        }, '定位文件'),
        h('button', {
          class: 'btn btn-sm btn-danger',
          onclick: async () => {
            const it = items[index];
            const ok = await confirmDialog({
              title: '删除截图',
              message: `确定删除 ${it.name} 吗？`,
              confirmText: '删除',
              danger: true,
            });
            if (!ok) return;
            try {
              await call(window.api.shots.remove, { instanceId: i.id, name: it.name });
              toast('已删除', 'success');
              items.splice(index, 1);
              if (!items.length) {
                close();
                render();
                return;
              }
              index = Math.min(index, items.length - 1);
              paint();
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '删除'),
      ],
      width: 900,
      onClose: () => document.removeEventListener('keydown', onKey),
    });
  }

  window.Pages.worlds = {
    render,
    onShow: render,
    backupAll,
    openShots() {
      tab = 'shots';
      window.App.go('worlds');
    },
  };
})();
