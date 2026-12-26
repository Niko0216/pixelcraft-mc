/* 启动页 */
(function () {
  'use strict';
  const {
    h, clear, call, toast, state, copy, emptyState, kv, switchEl,
    loaderIcon, loaderLabel, accountTypeLabel, instanceMeta, confirmDialog, openModal,
  } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let logEl = null;
  let logBuffer = [];
  let lastExit = null;

  const ICON_CHOICES = ['🌿', '📦', '⚔', '🔥', '🧵', '🧶', '💎', '🧪', '🏰', '🚀', '🐉', '⭐'];
  const LEGACY_ICON = { grass: '🌿', pack: '📦' };

  function iconOf(inst) {
    if (!inst) return '📦';
    const ic = inst.icon;
    if (!ic) return loaderIcon(inst.loader);
    if (LEGACY_ICON[ic]) return LEGACY_ICON[ic];
    if (ic.length <= 2) return ic;
    return loaderIcon(inst.loader);
  }

  function appendLog(entry) {
    logBuffer.push(entry);
    if (logBuffer.length > 800) logBuffer.splice(0, 200);
    if (!logEl) return;
    const div = h('div', { class: `log-line log-${entry.type || 'stdout'}` }, String(entry.text || '').replace(/\n$/, ''));
    logEl.appendChild(div);
    const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80;
    if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
  }

  function clearLog() {
    logBuffer = [];
    if (logEl) clear(logEl);
  }

  /* ---------- 渲染 ---------- */

  function render() {
    root = document.getElementById('page-home');
    if (!root) return;
    clear(root);

    const inst = state.selectedInstance;
    const acc = state.selectedAccount;

    const left = h('div', {});
    const right = h('div', {});

    /* ---- 英雄区 ---- */
    const hero = h('div', { class: 'hero' },
      h('div', { class: 'hero-top' },
        h('div', { class: 'hero-icon' }, iconOf(inst)),
        h('div', { class: 'grow' },
          h('div', { class: 'hero-instance' }, inst ? inst.name : '还没有实例'),
          h('div', { class: 'hero-meta' },
            inst ? h('span', { class: 'tag tag-blue' }, instanceMeta(inst)) : h('span', { class: 'tag' }, '未选择版本'),
            h('span', { class: 'tag' }, acc ? `${acc.name}（${accountTypeLabel(acc.type)}）` : '未选择账号'),
            inst && inst.autoJoin ? h('span', { class: 'tag tag-green' }, `自动进入 ${inst.autoJoin}`) : null,
          ),
        ),
      ),
      h('div', { class: 'hero-actions' },
        h('button', {
          class: `launch-btn ${state.gameRunning ? 'running' : ''}`,
          id: 'btn-launch',
          onclick: onLaunch,
          disabled: !inst || !acc,
        }, state.gameRunning ? '结束游戏' : '启动游戏'),
        inst ? h('button', { class: 'btn', onclick: () => openEdit(inst) }, '编辑实例') : null,
        h('button', { class: 'btn', onclick: () => window.App.go('versions') }, '安装新版本'),
        h('button', { class: 'btn btn-ghost', onclick: () => window.App.go('accounts') }, '切换账号'),
      ),
      !inst ? h('div', { class: 'field-hint', style: { marginTop: '12px' } }, '先到「版本」页创建一个实例，再回来启动。') : null,
      !acc && inst ? h('div', { class: 'field-hint', style: { marginTop: '12px' } }, '还没有账号，到「账号」页添加一个离线账号或登录正版。') : null,
    );
    left.appendChild(hero);

    /* ---- 概览指标 ---- */
    left.appendChild(h('div', { class: 'stat-row' },
      stat('实例', String(state.instances.length), '独立存档与模组'),
      stat('已装版本', String(state.installedVersions.length), '含加载器版本'),
      stat('账号', acc ? acc.name : '未登录', acc ? accountTypeLabel(acc.type) : '点此添加'),
      stat('下载源', state.settings.mirror === 'bmclapi' ? 'BMCLAPI' : (state.settings.mirror === 'official' ? '官方源' : '自动最快'),
        state.settings.mirror === 'auto' ? '按实测速度选源' : (state.settings.autoMirrorFallback === false ? '固定源' : '失败自动回退')),
    ));

    /* ---- 实例列表 ---- */
    const dirs = state.gameDirs || [];
    const dirSel = h('select', {
      style: { maxWidth: '230px' },
      onchange: (e) => window.App.switchGameDir(e.target.value),
    }, dirs.map((d) => h('option', { value: d.id }, `${d.name}（${d.instanceCount} 个实例）`)));
    if (state.activeGameDirId) dirSel.value = state.activeGameDirId;
    const activeDir = dirs.find((d) => d.id === state.activeGameDirId);

    const instCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '我的实例',
        h('span', { class: 'card-sub' }, `${state.instances.length} 个`),
        h('span', { class: 'spacer' }),
        dirs.length > 1
          ? h('span', { class: 'field-hint', style: { margin: 0 } }, '游戏目录')
          : (activeDir ? h('span', { class: 'field-hint', style: { margin: 0 } }, `游戏目录：${activeDir.name}`) : null),
        dirs.length > 1 ? dirSel : null,
        h('button', { class: 'btn btn-sm', onclick: () => window.App.go('settings') }, '管理目录'),
        h('button', { class: 'btn btn-sm', onclick: () => window.App.go('versions') }, '新建'),
      ),
    );

    if (!state.instances.length) {
      instCard.appendChild(emptyState({
        icon: '🧱',
        title: '还没有实例',
        desc: '前往「版本」页选择游戏版本并创建实例，或导入一个整合包',
        action: h('button', { class: 'btn btn-primary', onclick: () => window.App.go('versions') }, '去创建实例'),
      }));
    } else {
      const grid = h('div', { class: 'inst-grid' });
      state.instances.forEach((i) => {
        const selected = inst && inst.id === i.id;
        grid.appendChild(h('div', {
          class: `inst-card ${selected ? 'selected' : ''}`,
          onclick: () => selectInstance(i.id),
        },
          h('div', { class: 'inst-card-head' },
            h('div', { class: 'inst-card-icon' }, iconOf(i)),
            h('div', { class: 'grow' },
              h('div', { class: 'inst-card-name' }, i.name),
              h('div', { class: 'inst-card-meta' }, instanceMeta(i),
                i.dirInfo && i.dirInfo.mode !== 'isolated'
                  ? h('span', { class: 'tag tag-amber', style: { marginLeft: '6px' } }, window.Core.dirModeLabel(i.dirInfo.mode))
                  : null,
                i.incomplete
                  ? h('span', { class: 'tag tag-amber', style: { marginLeft: '6px' } }, `未完成（${i.failedCount || 0} 个文件缺失）`)
                  : null),
            ),
          ),
          h('div', { class: 'inst-card-actions' },
            i.incomplete
              ? h('button', {
                class: 'btn btn-sm btn-primary',
                onclick: async (e) => {
                  e.stopPropagation();
                  try {
                    toast('开始补下缺失文件，可在任务中心查看进度', 'info', 4000);
                    const res = await call(window.api.modpack.retry, { instanceId: i.id });
                    if (res.failed && res.failed.length) toast(`仍有 ${res.failed.length} 个文件失败`, 'warn', 6000);
                    else toast('缺失文件已全部补齐', 'success', 4000);
                    await window.App.refreshAll();
                  } catch (err) { toast(`重试失败：${err.message}`, 'error', 6000); }
                },
              }, '重试下载')
              : null,
            h('button', {
              class: 'btn btn-sm',
              onclick: (e) => { e.stopPropagation(); window.App.go('resources'); },
            }, '装模组'),
            h('button', {
              class: 'btn btn-sm',
              onclick: (e) => { e.stopPropagation(); openEdit(i); },
            }, '编辑'),
            h('button', {
              class: 'btn btn-sm',
              onclick: async (e) => {
                e.stopPropagation();
                try {
                  const created = await call(window.api.instances.duplicate, { id: i.id });
                  toast(`已复制为「${created.name}」`, 'success');
                  await window.App.refreshAll();
                } catch (err) { toast(err.message, 'error'); }
              },
            }, '复制'),
            h('button', {
              class: 'btn btn-sm btn-danger',
              onclick: (e) => { e.stopPropagation(); removeInstance(i); },
            }, '删除'),
          ),
        ));
      });
      instCard.appendChild(grid);
    }
    left.appendChild(instCard);

    /* ---- 右侧：崩溃分析 ---- */
    if (lastExit && lastExit.analysis && (lastExit.analysis.issues.length || lastExit.analysis.headline)) {
      right.appendChild(renderCrashCard(lastExit));
    }

    /* ---- 右侧：日志 ---- */
    const logCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' },
        '游戏日志',
        h('span', { class: 'card-sub' }, state.gameRunning ? '运行中' : '未运行'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm btn-ghost', onclick: clearLog }, '清空'),
        h('button', {
          class: 'btn btn-sm btn-ghost',
          onclick: async () => {
            const tail = logBuffer.slice(-60).map((e) => e.text).join('\n');
            if (!tail) return toast('日志是空的', 'info');
            await copy(tail, '日志已复制');
          },
        }, '复制'),
      ),
    );
    logEl = h('div', { class: 'log-panel', id: 'game-log' });
    logBuffer.forEach((e) => appendLog(e));
    logCard.appendChild(logEl);
    right.appendChild(logCard);

    /* ---- 快捷信息 ---- */
    right.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '当前配置'),
      kv('游戏根目录', state.appInfo ? state.appInfo.paths.root : '-'),
      kv('当前游戏目录', state.appInfo ? (state.appInfo.paths.gameDir || '-') : '-'),
      kv('下载源', state.settings.mirror === 'bmclapi' ? 'BMCLAPI 镜像' : '官方源'),
      kv('内存', `${state.settings.minMemory || 1024} MB ~ ${state.settings.maxMemory || 4096} MB`),
      kv('Java', state.settings.javaMode === 'custom' && state.settings.javaPath ? state.settings.javaPath : '自动检测 / 自动下载'),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', {
          class: 'btn btn-sm',
          onclick: () => state.appInfo && call(window.api.app.openPath, state.appInfo.paths.root),
        }, '打开游戏根目录'),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => state.appInfo && state.appInfo.paths.gameDir
            && call(window.api.app.openPath, state.appInfo.paths.gameDir),
        }, '打开当前游戏目录'),
        h('button', {
          class: 'btn btn-sm btn-ghost',
          onclick: () => state.appInfo && call(window.api.app.openPath, state.appInfo.paths.logs),
        }, '打开日志目录'),
      ),
    ));

    root.appendChild(h('div', { class: 'home-grid' }, left, right));
  }

  function stat(label, value, sub) {
    return h('div', { class: 'stat-card' },
      h('div', { class: 'stat-label' }, label),
      h('div', { class: 'stat-value' }, value),
      h('div', { class: 'stat-sub' }, sub),
    );
  }

  function renderCrashCard(exit) {
    const a = exit.analysis;
    const card = h('div', { class: 'card' },
      h('div', { class: 'card-title' },
        '上次退出诊断',
        h('span', { class: `tag ${exit.code === 0 ? 'tag-green' : 'tag-red'}` }, `退出码 ${exit.code}`),
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => copy(exit.diagnostics || '', '诊断信息已复制'),
        }, '复制诊断信息'),
      ),
      a.headline ? h('div', { class: 'issue error' },
        h('div', { class: 'issue-title' }, '崩溃原因'),
        h('div', { class: 'issue-detail' }, a.headline),
      ) : null,
    );
    a.issues.forEach((iss) => {
      card.appendChild(h('div', { class: `issue ${iss.level === 'error' ? 'error' : ''}`, style: { marginTop: '9px' } },
        h('div', { class: 'issue-title' }, iss.title),
        h('div', { class: 'issue-detail' }, iss.advice),
        iss.evidence ? h('div', { class: 'issue-detail mono', style: { opacity: .75 } }, iss.evidence) : null,
      ));
    });
    if (exit.logFile) {
      card.appendChild(h('div', { class: 'field-hint' }, `完整日志：${exit.logFile}`));
    }
    return card;
  }

  /* ---------- 实例操作 ---------- */

  async function selectInstance(id) {
    await call(window.api.instances.select, id);
    await window.App.refreshAll();
  }

  async function removeInstance(inst) {
    let deleteFiles = false;
    const mode = inst.dirInfo ? inst.dirInfo.mode : 'isolated';
    const canDeleteFiles = mode === 'isolated';
    const extra = h('div', { style: { marginTop: '12px' } },
      canDeleteFiles
        ? switchEl(false, (v) => { deleteFiles = v; }, '同时删除存档、模组等文件（不可恢复）')
        : h('div', { class: 'field-hint' },
            mode === 'shared'
              ? '该实例与其他实例共用目录，删除时不会删除任何文件。'
              : '该实例使用自定义目录，删除时不会删除目录里的文件。'),
    );
    const ok = await confirmDialog({
      title: '删除实例',
      message: `确定删除实例「${inst.name}」吗？`,
      confirmText: '删除',
      danger: true,
      extra,
    });
    if (!ok) return;
    try {
      await call(window.api.instances.remove, { id: inst.id, deleteFiles });
      toast('实例已删除', 'success');
      await window.App.refreshAll();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function openEdit(inst) {
    const skins = await call(window.api.skins.list).catch(() => []);
    let icon = iconOf(inst);
    let close;

    const nameInput = h('input', { type: 'text', value: inst.name });
    const maxMem = h('input', { type: 'number', min: 512, step: 256, value: inst.maxMemory || '' , placeholder: `留空用全局（${state.settings.maxMemory || 4096}）` });
    const minMem = h('input', { type: 'number', min: 256, step: 256, value: inst.minMemory || '', placeholder: `留空用全局（${state.settings.minMemory || 1024}）` });
    const widthInput = h('input', { type: 'number', min: 0, value: inst.width || '', placeholder: '默认 854' });
    const heightInput = h('input', { type: 'number', min: 0, value: inst.height || '', placeholder: '默认 480' });
    const jvmArgs = h('textarea', { placeholder: '例如 -XX:+UseG1GC' }, inst.jvmArgs || '');
    const gameArgs = h('textarea', { placeholder: '例如 --width 1920 --height 1080' }, inst.gameArgs || '');
    const autoJoin = h('input', { type: 'text', value: inst.autoJoin || '', placeholder: '例如 play.example.com 或 1.2.3.4:25565' });
    const skinSel = h('select', {},
      h('option', { value: '' }, '不指定'),
      skins.map((s) => h('option', { value: s.file }, s.file.replace(/\.png$/, ''))),
    );
    skinSel.value = inst.skinFile || '';

    const iconRow = h('div', { class: 'chip-row' });
    function paintIcons() {
      clear(iconRow);
      ICON_CHOICES.forEach((ic) => {
        iconRow.appendChild(h('button', {
          class: `chip ${icon === ic ? 'active' : ''}`,
          onclick: () => { icon = ic; paintIcons(); },
        }, ic));
      });
    }
    paintIcons();

    /* ---- 目录与隔离 ---- */
    const dirs = state.gameDirs || [];
    const curDirId = inst.gameDirId || state.activeGameDirId || '';
    const dirSel = h('select', {}, dirs.map((d) => h('option', { value: d.id }, d.name)));
    dirSel.value = dirs.some((d) => d.id === curDirId) ? curDirId : (dirs[0] ? dirs[0].id : '');

    const globalIso = state.settings.versionIsolation !== false;
    const isoSel = h('select', {},
      h('option', { value: '' }, `跟随全局设置（当前：${globalIso ? '独立目录' : '共用目录'}）`),
      h('option', { value: 'true' }, '独立目录（版本隔离）'),
      h('option', { value: 'false' }, '共用目录（与其他实例共享存档与模组）'),
    );
    isoSel.value = typeof inst.isolated === 'boolean' ? String(inst.isolated) : '';

    const customInput = h('input', {
      type: 'text',
      value: inst.customDir || '',
      placeholder: '留空则放在所选游戏目录下',
    });
    const dirPreview = h('div', { class: 'field-hint mono' });

    function paintPreview() {
      const custom = customInput.value.trim();
      if (custom) {
        dirPreview.textContent = `实际目录：${custom}（自定义目录）`;
        return;
      }
      const gd = dirs.find((d) => d.id === dirSel.value);
      const base = gd ? gd.path : '';
      const iso = isoSel.value === '' ? globalIso : isoSel.value === 'true';
      dirPreview.textContent = `实际目录：${window.Core.joinPath(base, iso ? inst.id : 'shared')}`;
    }
    dirSel.addEventListener('change', paintPreview);
    isoSel.addEventListener('change', paintPreview);
    customInput.addEventListener('input', paintPreview);
    paintPreview();

    const body = h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '实例名称'), nameInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '图标'), iconRow),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '最大内存 (MB)'), maxMem),
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '初始内存 (MB)'), minMem),
      ),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '窗口宽度'), widthInput),
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '窗口高度'), heightInput),
      ),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '所属游戏目录'), dirSel,
        h('div', { class: 'field-hint' }, '实例的存档、模组与配置放在这个目录下；更多目录在「设置 → 游戏目录」里管理')),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '版本隔离'), isoSel,
        h('div', { class: 'field-hint' }, '独立目录：存档、模组、配置只属于这个实例；共用目录：与同一游戏目录下其他未隔离的实例共享')),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '自定义游戏目录'),
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, customInput),
          h('button', {
            class: 'btn',
            onclick: async () => {
              try {
                const p = await call(window.api.app.selectDirectory, { title: '选择该实例的游戏目录' });
                if (p) { customInput.value = p; paintPreview(); }
              } catch (e) { toast(e.message, 'error'); }
            },
          }, '浏览…'),
          h('button', {
            class: 'btn btn-ghost',
            onclick: () => { customInput.value = ''; paintPreview(); },
          }, '清除'),
        ),
        h('div', { class: 'field-hint' }, '填写后优先使用该目录（绝对路径），不再受游戏目录与隔离开关影响'),
      ),
      dirPreview,
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '启动后自动进入服务器'), autoJoin,
        h('div', { class: 'field-hint' }, '填服务器地址后，启动游戏会直接连接该服务器')),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '离线皮肤'), skinSel,
        h('div', { class: 'field-hint' }, '离线/皮肤站账号会生成本地皮肤资源包（仅本机可见）')),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '额外 JVM 参数'), jvmArgs),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '额外游戏参数'), gameArgs),
    );

    const saveBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        saveBtn.disabled = true;
        try {
          const patch = {
            name: nameInput.value.trim() || inst.name,
            icon,
            maxMemory: Number(maxMem.value) || 0,
            minMemory: Number(minMem.value) || 0,
            width: Number(widthInput.value) || 0,
            height: Number(heightInput.value) || 0,
            autoJoin: autoJoin.value.trim() || null,
            skinFile: skinSel.value || null,
            jvmArgs: jvmArgs.value.trim(),
            gameArgs: gameArgs.value.trim(),
          };

          // 目录相关改动：先确认是否迁移文件
          const dirPatch = {};
          if (dirSel.value && dirSel.value !== curDirId) dirPatch.gameDirId = dirSel.value;
          const isoVal = isoSel.value === '' ? null : isoSel.value === 'true';
          const curIso = typeof inst.isolated === 'boolean' ? inst.isolated : null;
          if (isoVal !== curIso) dirPatch.isolated = isoVal;
          const customVal = customInput.value.trim() || null;
          if (customVal !== (inst.customDir || null)) dirPatch.customDir = customVal;

          let moveFiles = false;
          if (Object.keys(dirPatch).length) {
            const ok = await confirmDialog({
              title: '更改实例目录',
              message: '这个实例的存放目录会发生变化。',
              confirmText: '应用',
              extra: h('div', { style: { marginTop: '12px' } },
                switchEl(true, (v) => { moveFiles = v; }, '把现有的存档、模组等文件迁移到新目录（不勾选则留在原处）'),
                h('div', { class: 'field-hint' }, '涉及共用目录时不会迁移文件，避免带走其他实例的数据。'),
              ),
            });
            if (!ok) return;
            Object.assign(patch, dirPatch);
          }

          const res = await call(window.api.instances.update, { id: inst.id, patch, moveFiles });
          const ch = res && res.dirChange;
          if (ch && ch.from !== ch.to) {
            if (ch.moveError) toast(`目录已更改，但迁移文件失败：${ch.moveError}`, 'warn', 7000);
            else if (ch.sharedInvolved) toast('目录已更改（涉及共用目录，未迁移文件）', 'info', 4200);
            else if (ch.moved) toast(`目录已更改，已迁移 ${ch.moved} 项`, 'success', 3600);
            else toast('目录已更改', 'success');
          } else {
            toast('实例已保存', 'success');
          }
          close();
          await window.App.refreshAll();
        } catch (e) {
          toast(e.message, 'error');
        } finally {
          saveBtn.disabled = false;
        }
      },
    }, '保存');

    close = openModal({
      title: `编辑实例 · ${inst.name}`,
      body,
      footer: [
        h('button', { class: 'btn', onclick: () => close() }, '取消'),
        h('button', {
          class: 'btn',
          onclick: async () => {
            try {
              const res = await call(window.api.modpack.export, { instanceId: inst.id, includeSaves: false });
              if (res) toast(`已导出：${res.file}`, 'success', 5000);
            } catch (e) { toast(`导出失败：${e.message}`, 'error'); }
          },
        }, '导出为整合包'),
        saveBtn,
      ],
      width: 620,
    });
  }

  /* ---------- 启动 ---------- */

  async function preflight(inst) {
    let res;
    try {
      res = await call(window.api.instances.preflight, { id: inst.id });
    } catch (e) {
      return true; // 预检本身失败不阻断
    }
    if (res.ok) return true;

    const errors = res.checks.filter((c) => !c.ok && c.level === 'error');
    const warnings = res.checks.filter((c) => !c.ok && c.level === 'warn');
    if (!errors.length && !warnings.length) return true;

    const body = h('div', {},
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        errors.length ? '启动前发现以下问题，可能导致游戏无法启动：' : '启动前有以下提醒：'),
    );
    res.checks.forEach((c) => {
      body.appendChild(h('div', {
        class: `issue ${!c.ok && c.level === 'error' ? 'error' : ''}`,
        style: { marginBottom: '8px' },
      },
        h('div', { class: 'issue-title' },
          h('span', { class: c.ok ? 'health-ok' : (c.level === 'error' ? 'health-bad' : ''), style: { color: c.ok ? 'var(--green)' : (c.level === 'error' ? 'var(--red)' : 'var(--amber)') } },
            c.ok ? '✓' : (c.level === 'error' ? '✕' : '!')),
          c.name,
        ),
        h('div', { class: 'issue-detail' }, c.message),
      ));
    });

    return new Promise((resolve) => {
      let close;
      const buttons = [h('button', { class: 'btn', onclick: () => { close(); resolve(false); } }, '取消')];

      const repairable = errors.some((c) => c.repairable);
      if (repairable) {
        buttons.push(h('button', {
          class: 'btn',
          onclick: async () => {
            close();
            try {
              toast('正在补齐缺失文件…', 'info');
              await call(window.api.versions.install, { id: inst.versionId });
              toast('文件已补齐', 'success');
              resolve(true);
            } catch (e) {
              toast(`修复失败：${e.message}`, 'error', 6000);
              resolve(false);
            }
          },
        }, '修复缺失文件'));
      }
      if (!errors.length) {
        buttons.push(h('button', { class: 'btn btn-primary', onclick: () => { close(); resolve(true); } }, '仍然启动'));
      } else {
        buttons.push(h('button', {
          class: 'btn btn-danger',
          onclick: () => { close(); resolve(true); },
        }, '忽略并启动'));
      }

      close = openModal({ title: '启动前检查', body, footer: buttons, width: 560 });
    });
  }

  async function launchSelected() {
    return onLaunch();
  }

  async function onLaunch() {
    const inst = state.selectedInstance;
    if (!inst) return toast('请先选择实例', 'warn');

    if (state.gameRunning) {
      await call(window.api.game.kill);
      toast('已请求结束游戏', 'info');
      return;
    }

    const btn = document.getElementById('btn-launch');
    if (btn) btn.disabled = true;
    try {
      window.Core.setStatus('正在检查启动环境…', true);
      const ok = await preflight(inst);
      if (!ok) return;

      window.Core.setStatus('正在准备启动…', true);
      const res = await call(window.api.instances.launch, {
        id: inst.id,
        server: inst.autoJoin || null,
      });
      window.Core.trackTask(res.taskId, '启动');
      appendLog({ type: 'info', text: `[启动器] 已拉起游戏进程 (pid=${res.pid})` });
      state.gameRunning = true;
      lastExit = null;
      render();
      toast('游戏启动中', 'success');
    } catch (e) {
      toast(`启动失败：${e.message}`, 'error', 6000);
      appendLog({ type: 'error', text: `[启动器] 启动失败：${e.message}` });
    } finally {
      window.Core.setProgress(null);
      window.Core.setStatus('就绪');
      const b = document.getElementById('btn-launch');
      if (b) b.disabled = false;
    }
  }

  function onGameExit(payload) {
    state.gameRunning = false;
    lastExit = payload || null;
    render();
    if (payload && payload.analysis && (payload.analysis.issues.length || payload.analysis.headline)) {
      showCrashDialog(payload);
    }
  }

  function showCrashDialog(exit) {
    const a = exit.analysis;
    const body = h('div', {},
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        `游戏退出码 ${exit.code}。启动器分析了日志，找到 ${a.issues.length} 个可能的原因：`),
    );
    if (a.headline) {
      body.appendChild(h('div', { class: 'issue error', style: { marginBottom: '9px' } },
        h('div', { class: 'issue-title' }, '崩溃原因'),
        h('div', { class: 'issue-detail' }, a.headline),
      ));
    }
    a.issues.forEach((iss) => {
      body.appendChild(h('div', {
        class: `issue ${iss.level === 'error' ? 'error' : ''}`,
        style: { marginBottom: '9px' },
      },
        h('div', { class: 'issue-title' }, iss.title),
        h('div', { class: 'issue-detail' }, iss.advice),
        iss.evidence ? h('div', { class: 'issue-detail mono', style: { opacity: .7 } }, iss.evidence) : null,
      ));
    });

    let close;
    close = openModal({
      title: '游戏异常退出 · 诊断',
      body,
      footer: [
        h('button', { class: 'btn', onclick: () => close() }, '知道了'),
        h('button', {
          class: 'btn',
          onclick: () => exit.logFile && call(window.api.app.openPath, exit.logFile),
        }, '打开日志文件'),
        h('button', {
          class: 'btn btn-primary',
          onclick: () => copy(exit.diagnostics || '', '诊断信息已复制'),
        }, '复制诊断信息'),
      ],
      width: 620,
    });
  }

  window.Pages.home = {
    render,
    appendLog,
    clearLog,
    launchSelected,
    onGameExit,
  };
})();
