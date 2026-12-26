/* 版本页：浏览远程版本、选择加载器安装、已安装版本管理、整合包导入导出 */
(function () {
  'use strict';
  const {
    h, clear, call, toast, state, formatDate, formatBytes, formatNumber,
    emptyState, confirmDialog, openModal, loaderIcon, pagedList,
  } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let tab = 'install';
  let filter = { showSnapshots: false, showOld: false, query: '' };
  let loading = false;
  let versionCache = null;

  // 整合包
  let packQuery = '';
  let packSource = 'modrinth'; // 'modrinth' | 'curseforge'
  let packResults = null;
  let packLoading = false;

  const PACK_SOURCES = [
    { id: 'modrinth', label: 'Modrinth' },
    { id: 'curseforge', label: 'CurseForge' },
  ];

  const TYPE_LABEL = { release: '正式版', snapshot: '快照', old_beta: 'Beta', old_alpha: 'Alpha' };
  const TYPE_TAG = { release: 'tag-green', snapshot: 'tag-amber', old_beta: 'tag', old_alpha: 'tag' };

  async function loadVersions(force) {
    if (versionCache && !force) return versionCache;
    loading = true;
    render();
    try {
      const data = await call(window.api.versions.list, {
        showSnapshots: filter.showSnapshots,
        showOld: filter.showOld,
      });
      versionCache = data;
      state.remoteVersions = data.versions;
      return data;
    } finally {
      loading = false;
    }
  }

  function filtered() {
    const q = filter.query.trim().toLowerCase();
    let list = state.remoteVersions || [];
    if (q) list = list.filter((v) => v.id.toLowerCase().includes(q));
    return list.slice(0, 300);
  }

  function render() {
    root = document.getElementById('page-versions');
    if (!root) return;
    clear(root);

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '版本'),
      ),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => loadVersions(true).then(render) }, '刷新列表'),
        h('button', { class: 'btn btn-primary', onclick: openImport }, '导入整合包'),
      ),
    ));

    root.appendChild(h('div', { class: 'tabs' },
      tabBtn('install', '安装新版本'),
      tabBtn('installed', `已安装（${state.installedVersions.length}）`),
      tabBtn('packs', '整合包'),
    ));

    if (tab === 'install') renderInstall();
    else if (tab === 'installed') renderInstalled();
    else renderPacks();
  }

  function tabBtn(id, label) {
    return h('button', {
      class: `tab ${tab === id ? 'active' : ''}`,
      onclick: () => {
        tab = id;
        render();
        if (id === 'packs' && !packResults) searchPacks();
      },
    }, label);
  }

  /* ---------- 安装新版本 ---------- */

  function renderInstall() {
    const box = h('div', { class: 'card' },
      h('div', { class: 'row-wrap' },
        h('div', { class: 'grow', style: { minWidth: '220px' } },
          h('input', {
            type: 'text',
            placeholder: '搜索版本号，例如 1.21.1 / 26.4.1',
            value: filter.query,
            oninput: (e) => { filter.query = e.target.value; renderList(); },
          }),
        ),
        h('label', { class: 'check-row', style: { alignItems: 'center' } },
          h('input', {
            type: 'checkbox',
            checked: filter.showSnapshots,
            onchange: (e) => { filter.showSnapshots = e.target.checked; loadVersions(true).then(render); },
          }), '显示快照'),
        h('label', { class: 'check-row', style: { alignItems: 'center' } },
          h('input', {
            type: 'checkbox',
            checked: filter.showOld,
            onchange: (e) => { filter.showOld = e.target.checked; loadVersions(true).then(render); },
          }), '显示远古版本'),
      ),
    );
    root.appendChild(box);

    const listWrap = h('div', { id: 'version-list' });
    root.appendChild(listWrap);
    renderList();
  }

  function renderList() {
    const wrap = document.getElementById('version-list');
    if (!wrap) return;
    clear(wrap);

    if (loading) {
      wrap.appendChild(h('div', { class: 'list' },
        ...[1, 2, 3, 4, 5].map(() => h('div', { class: 'skeleton', style: { height: '64px' } })),
      ));
      return;
    }

    const list = filtered();
    if (!list.length) {
      wrap.appendChild(emptyState({
        icon: 'search',
        title: '没有匹配的版本',
        desc: '试试打开「显示快照」或清空搜索词',
      }));
      return;
    }

    const latest = versionCache && versionCache.latest ? versionCache.latest.release : null;
    wrap.appendChild(pagedList(list, (v) => {
      const installed = state.installedVersions.some((i) => i.id === v.id);
      return h('div', { class: 'list-item' },
        h('div', { class: 'item-icon' }, window.Icons.el(window.Icons.VERSION_TYPE_ICON[v.type] || 'clock', 18)),
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' },
            v.id,
            h('span', { class: `tag ${TYPE_TAG[v.type] || 'tag'}` }, TYPE_LABEL[v.type] || v.type),
            v.id === latest ? h('span', { class: 'tag tag-blue' }, '最新') : null,
            installed ? h('span', { class: 'tag tag-green' }, '已安装') : null,
          ),
          h('div', { class: 'item-desc' }, `发布于 ${formatDate(v.releaseTime)}`),
        ),
        h('div', { class: 'item-meta' },
          h('button', {
            class: 'btn btn-primary btn-sm',
            onclick: () => openInstallModal(v),
          }, installed ? '再装一个' : '安装'),
        ),
      );
    }, { batch: 60 }));
  }

  /* ---------- 安装弹窗 ---------- */

  async function openInstallModal(v) {
    let loader = 'vanilla';
    let loaderVersion = '';
    const body = h('div', {});
    const loaderSel = h('select', {
      onchange: async (e) => {
        loader = e.target.value;
        loaderVersion = '';
        await refreshLoaderVersions();
      },
    },
      h('option', { value: 'vanilla' }, '原版（不装加载器）'),
      h('option', { value: 'fabric' }, 'Fabric（推荐，轻量）'),
      h('option', { value: 'quilt' }, 'Quilt'),
      h('option', { value: 'neoforge' }, 'NeoForge'),
      h('option', { value: 'forge' }, 'Forge'),
    );

    const loaderVerWrap = h('div', { class: 'field', style: { display: 'none' } },
      h('label', { class: 'field-label' }, '加载器版本'),
      h('select', { id: 'loader-version-select' }),
      h('div', { class: 'field-hint' }, '一般选列表第一个（最新稳定版）即可'),
    );

    const nameInput = h('input', { type: 'text', value: v.id });

    const dirs = state.gameDirs || [];
    const dirSel = h('select', {}, dirs.map((d) => h('option', { value: d.id }, d.name)));
    if (state.activeGameDirId) dirSel.value = state.activeGameDirId;
    const isoSel = h('select', {},
      h('option', { value: '' }, `跟随全局设置（当前：${state.settings.versionIsolation !== false ? '独立目录' : '共用目录'}）`),
      h('option', { value: 'true' }, '独立目录（版本隔离）'),
      h('option', { value: 'false' }, '共用目录（与其他实例共享存档与模组）'),
    );

    body.appendChild(h('div', { class: 'field' },
      h('label', { class: 'field-label' }, '游戏版本'),
      h('input', { type: 'text', value: v.id, disabled: true }),
    ));
    body.appendChild(h('div', { class: 'field' },
      h('label', { class: 'field-label' }, 'Mod 加载器'),
      loaderSel,
    ));
    body.appendChild(loaderVerWrap);
    body.appendChild(h('div', { class: 'field' },
      h('label', { class: 'field-label' }, '实例名称'),
      nameInput,
    ));
    body.appendChild(h('div', { class: 'field' },
      h('label', { class: 'field-label' }, '存放的游戏目录'),
      dirSel,
      h('div', { class: 'field-hint' }, '实例的存档、模组与配置会放在这个目录下'),
    ));
    body.appendChild(h('div', { class: 'field' },
      h('label', { class: 'field-label' }, '版本隔离'),
      isoSel,
    ));

    const progress = h('div', { class: 'field-hint', style: { marginTop: '8px' } });
    body.appendChild(progress);

    async function refreshLoaderVersions() {
      if (loader === 'vanilla') {
        loaderVerWrap.style.display = 'none';
        return;
      }
      loaderVerWrap.style.display = 'block';
      const sel = loaderVerWrap.querySelector('#loader-version-select');
      clear(sel);
      sel.appendChild(h('option', { value: '' }, '加载中…'));
      try {
        let list;
        if (loader === 'fabric' || loader === 'quilt') {
          list = await call(window.api.loaders.versions, loader);
        } else {
          list = await call(window.api.loaders.forgeVersions, { loader, mcVersion: v.id });
        }
        clear(sel);
        if (!list.length) {
          sel.appendChild(h('option', { value: '' }, '该版本没有可用加载器'));
          loaderVersion = '';
          return;
        }
        list.slice(0, 60).forEach((item, idx) => {
          sel.appendChild(h('option', { value: item.version },
            `${item.version}${item.stable === false ? '（测试版）' : ''}${idx === 0 ? ' · 最新' : ''}`));
        });
        loaderVersion = list[0].version;
        sel.value = loaderVersion;
        sel.onchange = () => { loaderVersion = sel.value; };
      } catch (e) {
        clear(sel);
        sel.appendChild(h('option', { value: '' }, `获取失败：${e.message}`));
      }
    }

    let close;
    const installBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        installBtn.disabled = true;
        try {
          progress.textContent = '正在安装，可在右上角「任务」里查看进度…';
          let res;
          let taskId;
          if (loader === 'vanilla') {
            const r = await call(window.api.versions.install, { id: v.id });
            taskId = r.taskId;
            res = { versionId: v.id, loader: 'vanilla' };
          } else {
            res = await call(window.api.loaders.install, {
              loader,
              mcVersion: v.id,
              loaderVersion,
            });
            taskId = res.taskId;
          }
          if (taskId) window.Core.trackTask(taskId, '安装');
          await call(window.api.instances.create, {
            name: nameInput.value.trim() || v.id,
            versionId: res.versionId,
            mcVersion: v.id,
            loader,
            loaderVersion,
            gameDirId: dirSel.value || undefined,
            isolated: isoSel.value === '' ? undefined : isoSel.value === 'true',
          });
          toast(`已安装并创建实例「${nameInput.value.trim() || v.id}」`, 'success');
          close();
          await window.App.refreshAll();
          tab = 'installed';
          render();
        } catch (e) {
          progress.textContent = `安装失败：${e.message}`;
          toast(`安装失败：${e.message}`, 'error', 7000);
        } finally {
          installBtn.disabled = false;
          window.Core.setProgress(null);
          window.Core.setStatus('就绪');
        }
      },
    }, '开始安装');

    close = openModal({
      title: `安装 ${v.id}`,
      body,
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消'), installBtn],
      width: 520,
    });
  }

  /* ---------- 已安装 ---------- */

  function renderInstalled() {
    if (!state.installedVersions.length) {
      root.appendChild(emptyState({
        icon: 'box',
        title: '还没有安装任何版本',
        desc: '切换到「安装新版本」页开始安装',
      }));
      return;
    }

    const ul = h('div', { class: 'list' });
    state.installedVersions
      .slice()
      .sort((a, b) => String(b.releaseTime || '').localeCompare(String(a.releaseTime || '')))
      .forEach((v) => {
        const usedBy = state.instances.filter((i) => i.versionId === v.id);
        ul.appendChild(h('div', { class: 'list-item' },
          h('div', { class: 'item-icon' }, loaderIcon(guessLoader(v.id))),
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' },
              v.id,
              v.inheritsFrom ? h('span', { class: 'tag tag-blue' }, `继承 ${v.inheritsFrom}`) : null,
              v.hasJar ? h('span', { class: 'tag tag-green' }, '客户端就绪') : h('span', { class: 'tag tag-amber' }, '缺少客户端'),
              usedBy.length ? h('span', { class: 'tag' }, `${usedBy.length} 个实例在用`) : null,
            ),
            h('div', { class: 'item-desc' },
              `主类：${v.mainClass || '-'}${v.javaVersion ? ` · 需要 Java ${v.javaVersion.majorVersion}+` : ''}`),
          ),
          h('div', { class: 'item-meta' },
            h('button', {
              class: 'btn btn-sm',
              onclick: () => verifyVersion(v),
            }, '校验'),
            h('button', {
              class: 'btn btn-sm',
              onclick: async () => {
                try {
                  await call(window.api.instances.create, {
                    name: v.id,
                    versionId: v.id,
                    mcVersion: v.inheritsFrom || v.id,
                    loader: guessLoader(v.id),
                  });
                  toast('已用该版本创建实例', 'success');
                  await window.App.refreshAll();
                } catch (e) {
                  toast(e.message, 'error');
                }
              },
            }, '创建实例'),
          ),
        ));
      });
    root.appendChild(ul);
  }

  async function verifyVersion(v) {
    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '90px' } }));
    let close;
    close = openModal({ title: `校验 ${v.id}`, body, width: 520 });
    try {
      const res = await call(window.api.versions.verify, { id: v.id });
      clear(body);
      if (res.ok) {
        body.appendChild(h('div', { class: 'issue' },
          h('div', { class: 'issue-title' }, h('span', { class: 'health-ok' }, window.Icons.el('check', 14)), '文件完整'),
          h('div', { class: 'issue-detail' }, `已检查 ${res.checked} 个文件，全部存在。`),
        ));
        return;
      }
      body.appendChild(h('div', { class: 'issue error' },
        h('div', { class: 'issue-title' }, h('span', { class: 'health-bad' }, window.Icons.el('close', 14)), `缺少 ${res.missing.length} 项`),
        h('div', { class: 'issue-detail' }, res.missing.map((m) => m.name).join('、')),
      ));
      body.appendChild(h('div', { class: 'field-hint' }, '点「修复」会重新下载缺失的文件（已存在的文件会跳过）。'));

      const footer = document.getElementById('modal-footer');
      clear(footer);
      footer.style.display = 'flex';
      footer.appendChild(h('button', { class: 'btn', onclick: () => close() }, '关闭'));
      footer.appendChild(h('button', {
        class: 'btn btn-primary',
        onclick: async () => {
          close();
          try {
            toast('正在补齐缺失文件…', 'info');
            await call(window.api.versions.install, { id: v.id });
            toast('修复完成', 'success');
            await window.App.refreshAll();
          } catch (e) {
            toast(`修复失败：${e.message}`, 'error', 6000);
          }
        },
      }, '修复'));
    } catch (e) {
      clear(body);
      body.appendChild(emptyState({ icon: 'alert', title: '校验失败', desc: e.message }));
    }
  }

  function guessLoader(id) {
    if (/^fabric-loader/.test(id)) return 'fabric';
    if (/^quilt-loader/.test(id)) return 'quilt';
    if (/^neoforge/.test(id)) return 'neoforge';
    if (/forge/.test(id)) return 'forge';
    return 'vanilla';
  }

  /* ---------- 整合包 ---------- */

  async function searchPacks() {
    packLoading = true;
    render();
    try {
      packResults = packSource === 'curseforge'
        ? await call(window.api.cf.search, {
          query: packQuery,
          type: 'modpack',
          index: 'downloads',
          limit: 24,
          offset: 0,
        })
        : await call(window.api.res.search, {
          query: packQuery,
          type: 'modpack',
          index: 'downloads',
          limit: 24,
        });
    } catch (e) {
      toast(`搜索失败：${e.message}`, 'error');
      packResults = { hits: [], total: 0 };
    } finally {
      packLoading = false;
      render();
    }
  }

  /** 打开 MC 百科整合包搜索页（没有公开接口，只能手动下载后导入本地文件） */
  function openMcmodPacks() {
    const q = packQuery.trim();
    const url = q
      ? `https://search.mcmod.cn/s?key=${encodeURIComponent(q)}&filter=0`
      : 'https://www.mcmod.cn/modpack/';
    window.api.app.openExternal(url);
  }

  function renderPacks() {
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '从文件导入',
        h('span', { class: 'card-sub' }, '支持 Modrinth .mrpack 整合包'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-primary btn-sm', onclick: openImport }, '选择 .mrpack 文件'),
      ),
      h('div', { class: 'field-hint' },
        '导入会自动安装对应游戏版本与加载器、下载全部模组并解压覆盖文件，完成后生成一个独立实例。'),
    ));

    const searchInput = h('input', {
      type: 'text',
      placeholder: packSource === 'curseforge' ? '搜索 CurseForge 整合包…' : '搜索 Modrinth 整合包…',
      value: packQuery,
      onkeydown: (e) => { if (e.key === 'Enter') searchPacks(); },
      oninput: (e) => { packQuery = e.target.value; },
    });

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row-wrap' },
        h('div', { class: 'grow', style: { minWidth: '240px' } }, searchInput),
        h('button', { class: 'btn btn-primary', onclick: searchPacks }, '搜索'),
      ),
      h('div', { class: 'row-wrap', style: { marginTop: '12px' } },
        h('span', { class: 'field-label', style: { margin: 0 } }, '来源'),
        h('div', { class: 'chip-row' },
          PACK_SOURCES.map((s) => h('button', {
            class: `chip ${packSource === s.id ? 'active' : ''}`,
            onclick: () => {
              if (packSource === s.id) return;
              packSource = s.id;
              packResults = null;
              searchPacks();
            },
          }, s.label)),
        ),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm', onclick: openMcmodPacks }, '在 MC 百科搜索整合包'),
      ),
      h('div', { class: 'field-hint' },
        'MC 百科没有公开接口，无法自动下载；这里只打开搜索页，手动下载后用「导入整合包」选择本地文件导入'),
    ));

    const wrap = h('div', { id: 'pack-results' });
    root.appendChild(wrap);

    if (packLoading) {
      wrap.appendChild(h('div', { class: 'grid grid-3' },
        ...Array.from({ length: 6 }, () => h('div', { class: 'skeleton', style: { height: '150px' } })),
      ));
      return;
    }
    if (!packResults) {
      wrap.appendChild(emptyState({ icon: 'import', title: '搜索整合包', desc: '输入关键词，或直接点「搜索」浏览热门整合包' }));
      return;
    }
    if (!packResults.hits.length) {
      wrap.appendChild(emptyState({ icon: 'search', title: '没有找到整合包', desc: '换个关键词试试' }));
      return;
    }

    wrap.appendChild(h('div', { style: { margin: '4px 0 12px', color: 'var(--text-mute)', fontSize: '12.5px' } },
      `共 ${formatNumber(packResults.total)} 个整合包`));

    const grid = h('div', { class: 'grid grid-3' });
    packResults.hits.forEach((hit) => {
      grid.appendChild(h('div', { class: 'res-card' },
        h('div', { class: 'res-head' },
          h('div', {
            class: 'res-icon',
            style: hit.iconUrl ? { backgroundImage: `url(${hit.iconUrl})` } : {},
          }),
          h('div', { class: 'grow' },
            h('div', { class: 'res-title' }, hit.title),
            h('div', { class: 'res-author' }, `作者：${hit.author}`),
          ),
        ),
        h('div', { class: 'res-desc' }, hit.description || ''),
        h('div', { class: 'res-foot' },
          h('span', { class: 'stat-inline' }, window.Icons.el('download', 12), formatNumber(hit.downloads)),
          h('span', { class: 'spacer' }),
          h('button', {
            class: 'btn btn-sm btn-primary',
            onclick: (e) => {
              e.stopPropagation();
              if (packSource === 'curseforge') importFromCurseForge(hit);
              else importFromModrinth(hit);
            },
          }, '导入'),
        ),
      ));
    });
    wrap.appendChild(grid);
  }

  /** 导入完成但有文件失败：列出失败清单并提供「重试下载」 */
  function showPackFailures(res) {
    const failed = res.failed || [];
    const body = h('div', {},
      h('div', { class: 'item-desc' },
        `实例「${res.instance.name}」已创建，但有 ${failed.length} 个文件没下完。已下好的文件都保留着，点「重试下载」只补缺失的部分。`),
      h('div', { class: 'list', style: { maxHeight: '240px', overflow: 'auto', marginTop: '8px' } },
        failed.slice(0, 50).map((f) => h('div', { class: 'list-item' },
          h('div', { class: 'item-title' }, f.path),
          h('div', { class: 'item-desc' }, f.error || ''),
        )),
      ),
      failed.length > 50 ? h('div', { class: 'field-hint' }, `仅显示前 50 个，共 ${failed.length} 个`) : null,
    );

    let close;
    const retryBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        retryBtn.disabled = true;
        try {
          toast('开始补下缺失文件，可在任务中心查看进度', 'info', 4000);
          const r = await call(window.api.modpack.retry, { instanceId: res.instance.id });
          await window.App.refreshAll();
          if (r.failed && r.failed.length) {
            toast(`仍有 ${r.failed.length} 个文件失败`, 'warn', 6000);
            retryBtn.disabled = false;
          } else {
            toast('缺失文件已全部补齐', 'success', 4000);
            close();
          }
        } catch (e) {
          toast(`重试失败：${e.message}`, 'error', 6000);
          retryBtn.disabled = false;
        }
      },
    }, '重试下载');

    close = openModal({
      title: '导入完成（有文件失败）',
      body,
      footer: [h('button', { class: 'btn', onclick: () => close() }, '稍后再说'), retryBtn],
      width: 560,
    });
  }

  /** 导入完成后的统一收尾：刷新界面，按失败情况提示 */
  async function handleImportResult(res) {
    await window.App.refreshAll();
    window.App.go('home');
    if (res.failed && res.failed.length) {
      toast(`整合包已导入，但有 ${res.failed.length} 个文件失败`, 'warn', 6000);
      showPackFailures(res);
    } else {
      toast(`整合包已导入为实例「${res.instance.name}」`, 'success', 5000);
    }
  }

  /** 发起导入并收尾 */
  async function finishImport(promise) {
    try {
      toast('开始导入整合包，可在任务中心查看进度', 'info', 4000);
      const res = await promise;
      await handleImportResult(res);
      return true;
    } catch (e) {
      toast(`导入失败：${e.message}`, 'error', 7000);
      return false;
    } finally {
      window.Core.setProgress(null);
      window.Core.setStatus('就绪');
    }
  }

  /** Modrinth 整合包：先选版本，再导入 */
  async function importFromModrinth(hit) {
    let versions;
    try {
      versions = await call(window.api.res.versions, { projectId: hit.id });
    } catch (e) {
      return toast(`获取版本列表失败：${e.message}`, 'error', 6000);
    }
    if (!versions || !versions.length) return toast('该整合包没有可用版本', 'warn');

    const typeLabel = { release: '正式', beta: '测试', alpha: '预览' };
    const typeTag = { release: 'tag-green', beta: 'tag-amber', alpha: 'tag' };
    const list = h('div', { class: 'list', style: { maxHeight: '360px', overflow: 'auto' } });
    let close;

    const pick = async (v) => {
      const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
      const ok = await confirmDialog({
        title: '导入整合包',
        message: `将导入「${hit.title}」的 ${v.versionNumber || v.name}（${(v.gameVersions || []).join(' / ') || '未知版本'}）${file ? `，约 ${formatBytes(file.size)}` : ''}，创建为新的实例。`,
        confirmText: '开始导入',
      });
      if (!ok) return;
      close();
      await finishImport(call(window.api.modpack.importModrinth, {
        projectId: hit.id,
        versionId: v.id,
        name: hit.title,
      }));
    };

    versions.forEach((v, idx) => {
      const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
      list.appendChild(h('div', { class: 'list-item' },
        h('div', { class: 'item-title' },
          v.name || v.versionNumber || v.id,
          h('span', { class: `tag ${typeTag[v.type] || 'tag'}` }, typeLabel[v.type] || v.type || '未知'),
          idx === 0 ? h('span', { class: 'tag tag-blue' }, '最新') : null,
        ),
        h('div', { class: 'item-desc' },
          `${(v.gameVersions || []).join(' / ') || '未知版本'} · ${(v.loaders || []).join(', ') || '未标注加载器'} · ${formatDate(v.datePublished)}${file ? ` · ${formatBytes(file.size)}` : ''}`),
        h('div', { class: 'row', style: { marginTop: '6px' } },
          h('button', { class: 'btn btn-sm btn-primary', onclick: () => pick(v) }, '导入此版本'),
        ),
      ));
    });

    close = openModal({
      title: `选择版本 · ${hit.title}`,
      body: h('div', {},
        h('div', { class: 'field-hint' }, '第一个为最新版本。导入后若有文件缺失，可在实例卡片上点「重试下载」。'),
        list,
      ),
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消')],
      width: 620,
    });
  }

  /** CurseForge 整合包：先选文件（版本），再导入 */
  async function importFromCurseForge(hit) {
    let files;
    try {
      files = await call(window.api.cf.files, { projectId: hit.id });
    } catch (e) {
      return toast(`获取版本列表失败：${e.message}`, 'error', 6000);
    }
    if (!files || !files.length) return toast('该整合包没有可用版本', 'warn');

    const typeLabel = { release: '正式', beta: '测试', alpha: '预览' };
    const typeTag = { release: 'tag-green', beta: 'tag-amber', alpha: 'tag' };
    const list = h('div', { class: 'list', style: { maxHeight: '360px', overflow: 'auto' } });
    let close;

    const pick = async (f) => {
      const ok = await confirmDialog({
        title: '导入整合包',
        message: `将导入「${hit.title}」的 ${f.name || f.filename}（${(f.gameVersions || []).join(' / ') || '未知版本'}）${f.size ? `，约 ${formatBytes(f.size)}` : ''}，创建为新的实例。`,
        confirmText: '开始导入',
      });
      if (!ok) return;
      close();
      await finishImport(call(window.api.modpack.importCurseForge, {
        projectId: hit.id,
        fileId: f.id,
        name: hit.title,
      }));
    };

    files.forEach((f, idx) => {
      list.appendChild(h('div', { class: 'list-item' },
        h('div', { class: 'item-title' },
          f.name || f.filename,
          h('span', { class: `tag ${typeTag[f.type] || 'tag'}` }, typeLabel[f.type] || f.type || '未知'),
          idx === 0 ? h('span', { class: 'tag tag-blue' }, '最新') : null,
        ),
        h('div', { class: 'item-desc' },
          `${(f.gameVersions || []).join(' / ') || '未知版本'} · ${f.filename} · ${formatDate(f.datePublished)} · ${formatBytes(f.size)}`),
        h('div', { class: 'row', style: { marginTop: '6px' } },
          h('button', { class: 'btn btn-sm btn-primary', onclick: () => pick(f) }, '导入此版本'),
        ),
      ));
    });

    close = openModal({
      title: `选择版本 · ${hit.title}`,
      body: h('div', {},
        h('div', { class: 'field-hint' }, '第一个为最新版本。导入后若有文件缺失，可在实例卡片上点「重试下载」。'),
        list,
      ),
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消')],
      width: 620,
    });
  }

  /** 选择本地 .mrpack 并导入 */
  async function openImport() {
    let file;
    try {
      file = await call(window.api.app.selectFile, {
        title: '选择整合包文件',
        filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack', 'zip'] }, { name: '所有文件', extensions: ['*'] }],
      });
    } catch (e) {
      return toast(e.message, 'error');
    }
    if (!file) return;

    let info;
    try {
      info = await call(window.api.modpack.inspect, { file });
    } catch (e) {
      return toast(`无法读取整合包：${e.message}`, 'error', 6000);
    }

    const nameInput = h('input', { type: 'text', value: info.name });
    let includeOptional = false;
    const body = h('div', {},
      h('div', { class: 'card' },
        h('div', { class: 'card-title' }, info.name,
          h('span', { class: 'tag tag-blue' }, info.mcVersion || '未知版本'),
          info.loader !== 'vanilla' ? h('span', { class: 'tag tag-green' }, `${info.loader} ${info.loaderVersion || ''}`) : null,
        ),
        info.summary ? h('div', { class: 'item-desc' }, info.summary) : null,
        h('div', { class: 'item-desc' }, `${info.fileCount} 个模组文件 · 约 ${formatBytes(info.totalSize)}`),
      ),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '实例名称'), nameInput),
      window.Core.checkRow(false, (v) => { includeOptional = v; }, '同时下载可选模组（可选内容不一定兼容）'),
    );

    let close;
    const okBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        okBtn.disabled = true;
        try {
          toast('开始导入整合包，可在任务中心查看进度', 'info', 4000);
          const res = await call(window.api.modpack.importFile, {
            file,
            name: nameInput.value.trim() || info.name,
            includeOptional,
          });
          close();
          await handleImportResult(res);
        } catch (e) {
          toast(`导入失败：${e.message}`, 'error', 7000);
          okBtn.disabled = false;
        } finally {
          window.Core.setProgress(null);
          window.Core.setStatus('就绪');
        }
      },
    }, '开始导入');

    close = openModal({
      title: '导入整合包',
      body,
      footer: [h('button', { class: 'btn', onclick: () => close() }, '取消'), okBtn],
      width: 560,
    });
  }

  window.Pages.versions = {
    render,
    openImport,
    async onShow() {
      if (tab === 'install') await loadVersions(false);
      render();
    },
  };
})();
