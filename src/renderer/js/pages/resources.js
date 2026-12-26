/* 资源中心：Modrinth 模组 / 资源包 / 光影 / 数据包 + 已安装管理与模组体检 */
(function () {
  'use strict';
  const {
    h, clear, call, toast, state, formatNumber, formatBytes, formatDate,
    emptyState, confirmDialog, openModal, loaderLabel, pagedList,
  } = window.Core;
  window.Pages = window.Pages || {};

  const TYPES = [
    { id: 'mod', label: '模组', icon: 'puzzle' },
    { id: 'resourcepack', label: '资源包', icon: 'palette' },
    { id: 'shader', label: '光影', icon: 'sun' },
    { id: 'datapack', label: '数据包', icon: 'scroll' },
  ];

  const SOURCES = [
    { id: 'modrinth', label: 'Modrinth' },
    { id: 'curseforge', label: 'CurseForge' },
  ];

  const CATEGORY_PRESETS = {
    mod: ['optimization', 'utility', 'adventure', 'technology', 'magic', 'storage', 'food', 'worldgen', 'decoration', 'mobs', 'combat', 'transport'],
    resourcepack: ['16x', '32x', '64x', '128x', '256x', 'realistic', 'stylized', 'utility', 'themed', 'vanilla-like'],
    shader: ['realistic', 'stylistic', 'vanilla-like', 'performance', 'atmosphere'],
    datapack: ['adventure', 'utility', 'worldgen', 'gameplay', 'recipes', 'loot'],
  };

  let root = null;
  let view = 'mod'; // type id 或 'installed'
  let source = 'modrinth'; // 'modrinth' | 'curseforge'
  let query = '';
  let index = 'relevance';
  let results = null;
  let loading = false;
  let useInstanceFilter = true;
  let categories = [];
  let offset = 0;
  const LIMIT = 24;

  function currentInstance() {
    return state.selectedInstance;
  }

  function filterParams() {
    const inst = currentInstance();
    if (!useInstanceFilter || !inst) return {};
    return {
      gameVersion: inst.mcVersion || undefined,
      loader: inst.loader && inst.loader !== 'vanilla' ? inst.loader : undefined,
    };
  }

  /** 打开 MC 百科搜索页（没有公开接口，只能手动下载后用本地文件导入） */
  function openMcmod() {
    const q = query.trim();
    const url = q
      ? `https://search.mcmod.cn/s?key=${encodeURIComponent(q)}`
      : 'https://www.mcmod.cn/';
    window.api.app.openExternal(url);
  }

  async function doSearch(append = false) {
    loading = !append;
    if (!append) offset = 0;
    render();
    try {
      const type = view === 'installed' ? 'mod' : view;
      let res;
      if (source === 'curseforge') {
        const fp = filterParams();
        res = await call(window.api.cf.search, {
          query,
          type,
          index,
          limit: LIMIT,
          offset,
          gameVersion: fp.gameVersion || '',
          loader: fp.loader || '',
        });
      } else {
        res = await call(window.api.res.search, {
          query,
          type,
          index,
          limit: LIMIT,
          offset,
          categories,
          ...filterParams(),
        });
      }
      if (append && results) {
        results = { ...res, hits: [...results.hits, ...res.hits] };
      } else {
        results = res;
      }
    } catch (e) {
      toast(`搜索失败：${e.message}`, 'error');
      results = { hits: [], total: 0 };
    } finally {
      loading = false;
      render();
    }
  }

  function render() {
    root = document.getElementById('page-resources');
    if (!root) return;
    clear(root);

    const inst = currentInstance();
    const instDesc = inst
      ? `当前实例：${inst.name}（${inst.mcVersion || inst.versionId}${inst.loader && inst.loader !== 'vanilla' ? ' · ' + loaderLabel(inst.loader) : ''}）`
      : '未选择实例，搜索将不按版本过滤；安装前请先创建实例';

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '资源中心'),
        h('div', { class: 'page-desc' }, instDesc),
      ),
    ));

    const tabs = h('div', { class: 'tabs' });
    TYPES.forEach((t) => {
      tabs.appendChild(h('button', {
        class: `tab ${view === t.id ? 'active' : ''}`,
        onclick: () => {
          if (view === t.id) return;
          view = t.id;
          categories = [];
          results = null;
          doSearch();
        },
      }, window.Icons.el(t.icon, 14), t.label));
    });
    tabs.appendChild(h('button', {
      class: `tab ${view === 'installed' ? 'active' : ''}`,
      onclick: () => { view = 'installed'; render(); },
    }, '已安装'));
    root.appendChild(tabs);

    if (view === 'installed') {
      renderInstalled();
      return;
    }

    const searchInput = h('input', {
      type: 'text',
      placeholder: `搜索${TYPES.find((t) => t.id === view).label}…`,
      value: query,
      onkeydown: (e) => { if (e.key === 'Enter') doSearch(); },
      oninput: (e) => { query = e.target.value; },
    });
    const sortSel = h('select', {
      style: { width: '150px' },
      onchange: (e) => { index = e.target.value; doSearch(); },
    },
      h('option', { value: 'relevance' }, '按相关度'),
      h('option', { value: 'downloads' }, '按下载量'),
      h('option', { value: 'follows' }, '按关注数'),
      h('option', { value: 'updated' }, '按最近更新'),
      h('option', { value: 'newest' }, '按最新发布'),
    );
    sortSel.value = index;

    const catRow = h('div', { class: 'chip-row', style: { marginTop: '12px' } });
    (CATEGORY_PRESETS[view] || []).forEach((c) => {
      const active = categories.includes(c);
      catRow.appendChild(h('button', {
        class: `chip ${active ? 'active' : ''}`,
        onclick: () => {
          categories = active ? categories.filter((x) => x !== c) : [...categories, c];
          doSearch();
        },
      }, c));
    });
    if (categories.length) {
      catRow.appendChild(h('button', {
        class: 'chip',
        onclick: () => { categories = []; doSearch(); },
      }, '清除筛选'));
    }

    const sourceRow = h('div', { class: 'row-wrap', style: { marginTop: '12px' } },
      h('span', { class: 'field-label', style: { margin: 0 } }, '来源'),
      h('div', { class: 'chip-row' },
        SOURCES.map((s) => h('button', {
          class: `chip ${source === s.id ? 'active' : ''}`,
          onclick: () => {
            if (source === s.id) return;
            source = s.id;
            categories = [];
            results = null;
            doSearch();
          },
        }, s.label)),
      ),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-sm', onclick: openMcmod }, '在 MC 百科搜索'),
    );

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'row-wrap' },
        h('div', { class: 'grow', style: { minWidth: '240px' } }, searchInput),
        sortSel,
        h('button', { class: 'btn btn-primary', onclick: () => doSearch() }, '搜索'),
      ),
      sourceRow,
      source === 'modrinth' ? catRow : null,
      h('div', { class: 'row', style: { marginTop: '12px' } },
        window.Core.checkRow(useInstanceFilter, (v) => { useInstanceFilter = v; doSearch(); },
          '只显示适配当前实例版本/加载器的内容'),
      ),
      h('div', { class: 'field-hint' },
        'MC 百科没有公开接口，无法自动下载；这里只打开搜索页。模组请手动放进实例的 mods 文件夹，整合包请到「版本 → 从文件导入」选择本地文件'),
    ));

    const wrap = h('div', { id: 'res-results' });
    root.appendChild(wrap);
    renderResults();
  }

  function renderResults() {
    const wrap = document.getElementById('res-results');
    if (!wrap) return;
    clear(wrap);

    if (loading) {
      wrap.appendChild(h('div', { class: 'grid grid-3' },
        ...Array.from({ length: 6 }, () => h('div', { class: 'skeleton', style: { height: '150px' } })),
      ));
      return;
    }
    if (!results) {
      wrap.appendChild(emptyState({
        icon: 'search',
        title: '输入关键词开始搜索',
        desc: '也可以直接点「搜索」浏览热门内容',
      }));
      return;
    }
    if (!results.hits.length) {
      wrap.appendChild(emptyState({
        icon: 'jar',
        title: '没有找到内容',
        desc: '换个关键词，或取消勾选版本过滤',
      }));
      return;
    }

    wrap.appendChild(h('div', { style: { margin: '4px 0 12px', color: 'var(--text-mute)', fontSize: '12.5px' } },
      `共 ${formatNumber(results.total)} 个结果，已显示 ${results.hits.length} 个`));

    const grid = h('div', { class: 'grid grid-3' });
    results.hits.forEach((hit) => {
      grid.appendChild(h('div', {
        class: 'res-card',
        onclick: () => (source === 'curseforge' ? openCfProject(hit) : openProject(hit)),
      },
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
          source === 'curseforge'
            ? h('span', {}, `更新于 ${formatDate(hit.dateModified)}`)
            : h('span', { class: 'stat-inline' }, window.Icons.el('heart', 12), formatNumber(hit.follows)),
          h('span', { class: 'spacer' }),
          (hit.categories || []).slice(0, 2).map((c) => h('span', { class: 'tag' }, c)),
        ),
      ));
    });
    wrap.appendChild(grid);

    if (results.hits.length < results.total) {
      wrap.appendChild(h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '16px' } },
        h('button', {
          class: 'btn',
          onclick: () => {
            offset = results.hits.length;
            doSearch(true);
          },
        }, '加载更多'),
      ));
    }
  }

  /* ---------- 项目详情 ---------- */

  async function openProject(hit) {
    const inst = currentInstance();
    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '120px' } }));
    let close;
    close = openModal({ title: hit.title, body, width: 760 });

    try {
      const [project, versions] = await Promise.all([
        call(window.api.res.project, hit.id),
        call(window.api.res.versions, {
          projectId: hit.id,
          gameVersion: inst && useInstanceFilter ? inst.mcVersion : undefined,
          loader: inst && useInstanceFilter && inst.loader !== 'vanilla' ? inst.loader : undefined,
        }),
      ]);

      clear(body);
      body.appendChild(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '14px' } },
        h('div', {
          class: 'res-icon',
          style: { width: '64px', height: '64px', backgroundImage: project.iconUrl ? `url(${project.iconUrl})` : '' },
        }),
        h('div', { class: 'grow' },
          h('div', { style: { fontSize: '15.5px', fontWeight: 700 } }, project.title),
          h('div', { class: 'item-desc', style: { marginTop: '6px' } }, project.description || ''),
          h('div', { class: 'row-wrap', style: { marginTop: '8px' } },
            h('span', { class: 'tag' }, `下载 ${formatNumber(project.downloads)}`),
            h('span', { class: 'tag' }, `关注 ${formatNumber(project.followers)}`),
            project.license ? h('span', { class: 'tag' }, `许可 ${project.license}`) : null,
            project.sourceUrl ? h('button', {
              class: 'btn btn-sm btn-ghost',
              onclick: () => window.api.app.openExternal(project.sourceUrl),
            }, '源码') : null,
          ),
        ),
      ));

      body.appendChild(h('div', { class: 'divider' }));
      body.appendChild(h('div', { class: 'card-title' }, '选择版本安装',
        h('span', { class: 'card-sub' }, inst ? `将安装到实例「${inst.name}」` : '请先选择实例')));

      if (!versions.length) {
        body.appendChild(emptyState({
          icon: 'jar',
          title: '没有匹配当前版本/加载器的文件',
          desc: '可取消搜索页的版本过滤后再试',
        }));
      } else {
        const list = h('div', { class: 'list' });
        versions.slice(0, 20).forEach((v) => {
          const file = v.files.find((f) => f.primary) || v.files[0];
          list.appendChild(h('div', { class: 'list-item' },
            h('div', { class: 'item-main' },
              h('div', { class: 'item-title' },
                v.name || v.versionNumber,
                h('span', { class: `tag ${v.type === 'release' ? 'tag-green' : 'tag-amber'}` }, v.type),
                v.dependencies && v.dependencies.length
                  ? h('span', { class: 'tag' }, `${v.dependencies.length} 个依赖`)
                  : null,
              ),
              h('div', { class: 'item-desc' },
                `${v.versionNumber} · ${v.loaders.join('/')} · ${v.gameVersions.slice(0, 4).join(', ')}${v.gameVersions.length > 4 ? '…' : ''}`),
            ),
            h('div', { class: 'item-meta' },
              h('span', { style: { fontSize: '12px', color: 'var(--text-mute)' } },
                file ? formatBytes(file.size) : ''),
              h('button', {
                class: 'btn btn-primary btn-sm',
                onclick: async (e) => {
                  if (!inst) return toast('请先创建并选择实例', 'warn');
                  const btn = e.target;
                  btn.disabled = true;
                  btn.textContent = '安装中…';
                  try {
                    const res = await call(window.api.res.install, {
                      instanceId: inst.id,
                      projectId: hit.id,
                      versionId: v.id,
                      type: project.type,
                      gameVersion: inst.mcVersion,
                      loader: inst.loader,
                      withDependencies: true,
                    });
                    const files = res.installed.map((i) => i.filename).join('、');
                    toast(`已安装：${files}`, 'success', 5000);
                    if (res.installed.length > 1) {
                      toast(`含 ${res.installed.length - 1} 个必需依赖`, 'info');
                    }
                    btn.textContent = '已安装';
                  } catch (err) {
                    toast(`安装失败：${err.message}`, 'error', 6000);
                    btn.disabled = false;
                    btn.textContent = '安装';
                  } finally {
                    window.Core.setProgress(null);
                    window.Core.setStatus('就绪');
                  }
                },
              }, '安装'),
            ),
          ));
        });
        body.appendChild(list);
      }
    } catch (e) {
      clear(body);
      body.appendChild(emptyState({ icon: 'alert', title: '加载失败', desc: e.message }));
    }
  }

  /* ---------- CurseForge 项目详情 ---------- */

  async function openCfProject(hit) {
    const inst = currentInstance();
    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '120px' } }));
    let close;
    close = openModal({ title: hit.title, body, width: 760 });

    let files;
    try {
      files = await call(window.api.cf.files, {
        projectId: hit.id,
        gameVersion: inst && useInstanceFilter ? inst.mcVersion : '',
        loader: inst && useInstanceFilter && inst.loader !== 'vanilla' ? inst.loader : '',
      });
    } catch (e) {
      clear(body);
      body.appendChild(emptyState({ icon: 'alert', title: '加载失败', desc: e.message }));
      return;
    }

    clear(body);
    body.appendChild(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '14px' } },
      h('div', {
        class: 'res-icon',
        style: { width: '64px', height: '64px', backgroundImage: hit.iconUrl ? `url(${hit.iconUrl})` : '' },
      }),
      h('div', { class: 'grow' },
        h('div', { style: { fontSize: '15.5px', fontWeight: 700 } }, hit.title),
        h('div', { class: 'item-desc', style: { marginTop: '6px' } }, hit.description || ''),
        h('div', { class: 'row-wrap', style: { marginTop: '8px' } },
          h('span', { class: 'tag' }, `下载 ${formatNumber(hit.downloads)}`),
          h('span', { class: 'tag' }, `作者 ${hit.author}`),
          hit.dateModified ? h('span', { class: 'tag' }, `更新于 ${formatDate(hit.dateModified)}`) : null,
        ),
      ),
    ));

    body.appendChild(h('div', { class: 'divider' }));
    body.appendChild(h('div', { class: 'card-title' }, '选择版本安装',
      h('span', { class: 'card-sub' }, inst ? `将安装到实例「${inst.name}」` : '请先选择实例')));

    if (!files.length) {
      body.appendChild(emptyState({
        icon: 'jar',
        title: '没有匹配当前版本/加载器的文件',
        desc: '可取消搜索页的版本过滤后再试',
      }));
      return;
    }

    const list = h('div', { class: 'list' });
    files.slice(0, 20).forEach((f) => {
      const versions = f.gameVersions || [];
      list.appendChild(h('div', { class: 'list-item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' },
            f.name || f.filename,
            h('span', { class: `tag ${f.type === 'release' ? 'tag-green' : 'tag-amber'}` }, f.type),
          ),
          h('div', { class: 'item-desc' },
            `${f.filename} · ${versions.slice(0, 4).join(', ')}${versions.length > 4 ? '…' : ''} · ${formatDate(f.datePublished)}`),
        ),
        h('div', { class: 'item-meta' },
          h('span', { style: { fontSize: '12px', color: 'var(--text-mute)' } }, formatBytes(f.size)),
          h('button', {
            class: 'btn btn-primary btn-sm',
            onclick: async (e) => {
              if (!inst) return toast('请先创建并选择实例', 'warn');
              const btn = e.target;
              btn.disabled = true;
              btn.textContent = '安装中…';
              try {
                const res = await call(window.api.cf.install, {
                  instanceId: inst.id,
                  projectId: hit.id,
                  fileId: f.id,
                  type: hit.type || view,
                  withDependencies: true,
                });
                const names = res.installed.map((i) => i.filename).join('、');
                toast(`已安装：${names}`, 'success', 5000);
                if (res.installed.length > 1) {
                  toast(`含 ${res.installed.length - 1} 个必需依赖`, 'info');
                }
                btn.textContent = '已安装';
                render();
              } catch (err) {
                toast(`安装失败：${err.message}`, 'error', 6000);
                btn.disabled = false;
                btn.textContent = '安装';
              } finally {
                window.Core.setProgress(null);
                window.Core.setStatus('就绪');
              }
            },
          }, '安装'),
        ),
      ));
    });
    body.appendChild(list);
  }

  /* ---------- 已安装 ---------- */

  async function renderInstalled() {
    const inst = currentInstance();
    if (!inst) {
      root.appendChild(emptyState({
        icon: 'box',
        title: '请先选择实例',
        desc: '在「启动」页选择实例后再管理资源',
      }));
      return;
    }

    const head = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '实例资源',
        h('span', { class: 'card-sub' }, inst.name),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm btn-primary', onclick: () => runModScan(inst) }, '检测模组'),
        h('button', { class: 'btn btn-sm', onclick: () => checkUpdates() }, '检查更新'),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => call(window.api.instances.openDir, inst.id),
        }, '打开实例目录'),
      ),
      h('div', { class: 'field-hint' }, '「检测模组」会读取每个 jar 的元数据，找出重复模组、缺失的前置依赖和加载器不匹配的问题；「检查更新」按文件指纹向 Modrinth 查询适配当前版本与加载器的新版本。'),
    );
    root.appendChild(head);

    const wrap = h('div', { id: 'installed-wrap' }, h('div', { class: 'skeleton', style: { height: '80px' } }));
    root.appendChild(wrap);

    try {
      const groups = await Promise.all(TYPES.map(async (t) => ({
        type: t,
        items: await call(window.api.res.installed, { instanceId: inst.id, type: t.id }),
      })));

      clear(wrap);
      groups.forEach(({ type, items }) => {
        const card = h('div', { class: 'card' },
          h('div', { class: 'card-title' },
            window.Icons.el(type.icon, 15), type.label,
            h('span', { class: 'card-sub' }, `${items.length} 个文件`),
            h('span', { class: 'spacer' }),
            h('button', {
              class: 'btn btn-sm btn-ghost',
              onclick: () => call(window.api.res.openFolder, { instanceId: inst.id, type: type.id }),
            }, '打开文件夹'),
          ),
        );

        if (!items.length) {
          card.appendChild(h('div', { class: 'field-hint' }, `还没有安装${type.label}`));
        } else {
          card.appendChild(pagedList(items, (it) => h('div', { class: 'list-item' },
            h('div', { class: 'item-main' },
              h('div', { class: 'item-title' },
                it.name,
                it.enabled ? null : h('span', { class: 'tag tag-amber' }, '已禁用'),
              ),
              h('div', { class: 'item-desc' }, `${formatBytes(it.size)} · ${formatDate(new Date(it.mtime))}`),
            ),
            h('div', { class: 'item-meta' },
              h('button', {
                class: 'btn btn-sm',
                onclick: async () => {
                  try {
                    await call(window.api.res.setEnabled, {
                      instanceId: inst.id, type: type.id, fileName: it.fileName, enabled: !it.enabled,
                    });
                    toast(it.enabled ? '已禁用' : '已启用', 'success');
                    render();
                  } catch (e) { toast(e.message, 'error'); }
                },
              }, it.enabled ? '禁用' : '启用'),
              h('button', {
                class: 'btn btn-sm btn-danger',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: '删除文件',
                    message: `确定删除 ${it.name} 吗？`,
                    confirmText: '删除',
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await call(window.api.res.remove, { instanceId: inst.id, type: type.id, fileName: it.fileName });
                    toast('已删除', 'success');
                    render();
                  } catch (e) { toast(e.message, 'error'); }
                },
              }, '删除'),
            ),
          ), { batch: 60 }));
        }
        wrap.appendChild(card);
      });
    } catch (e) {
      clear(wrap);
      wrap.appendChild(emptyState({ icon: 'alert', title: '读取失败', desc: e.message }));
    }
  }

  async function runModScan(inst) {
    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '90px' } }));
    let close;
    close = openModal({ title: `模组体检 · ${inst.name}`, body, width: 680 });
    try {
      const res = await call(window.api.mods.scan, { instanceId: inst.id });
      clear(body);

      body.appendChild(h('div', { class: 'row-wrap', style: { marginBottom: '12px' } },
        h('span', { class: 'tag' }, `共 ${res.count} 个模组`),
        res.count === 0 ? null
          : res.issues.length
            ? h('span', { class: 'tag tag-red' }, `${res.issues.length} 个问题`)
            : h('span', { class: 'tag tag-green' }, '没有发现问题'),
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'btn btn-sm',
          onclick: () => call(window.api.res.openFolder, { instanceId: inst.id, type: 'mod' }),
        }, '打开 mods 文件夹'),
      ));

      if (!res.count) {
        body.appendChild(emptyState({ icon: 'puzzle', title: '这个实例还没有模组', desc: '到「模组」页搜索并安装' }));
        return;
      }

      if (res.issues.length) {
        res.issues.forEach((iss) => {
          body.appendChild(h('div', {
            class: `issue ${iss.level === 'error' ? 'error' : ''}`,
            style: { marginBottom: '9px' },
          },
            h('div', { class: 'issue-title' }, iss.title),
            h('div', { class: 'issue-detail' }, iss.detail),
          ));
        });
      } else {
        body.appendChild(h('div', { class: 'issue' },
          h('div', { class: 'issue-title' }, h('span', { class: 'health-ok' }, window.Icons.el('check', 14)), '模组状态良好'),
          h('div', { class: 'issue-detail' }, '没有发现重复模组、缺失前置或加载器不匹配的问题。'),
        ));
      }

      const list = h('div', { class: 'list', style: { marginTop: '12px' } });
      res.mods.forEach((m) => {
        list.appendChild(h('div', { class: 'list-item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' },
              m.name,
              m.id ? h('span', { class: 'tag' }, m.id) : null,
              m.version ? h('span', { class: 'tag tag-blue' }, m.version) : null,
              m.loader && m.loader !== 'unknown' ? h('span', { class: 'tag' }, m.loader) : null,
              m.enabled ? null : h('span', { class: 'tag tag-amber' }, '已禁用'),
            ),
            h('div', { class: 'item-desc mono' }, m.file),
          ),
        ));
      });
      body.appendChild(list);
    } catch (e) {
      clear(body);
      body.appendChild(emptyState({ icon: 'alert', title: '检测失败', desc: e.message }));
    }
  }

  /* ---------- 模组更新 ---------- */

  async function checkUpdates() {
    const inst = currentInstance();
    if (!inst) return toast('请先创建并选择实例', 'warn');

    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '90px' } }));
    let close;
    close = openModal({ title: `检查模组更新 · ${inst.name}`, body, width: 720 });

    let res;
    try {
      res = await call(window.api.mods.checkUpdates, { instanceId: inst.id });
    } catch (e) {
      if (!document.body.contains(body)) return;
      clear(body);
      body.appendChild(emptyState({ icon: 'alert', title: '检查失败', desc: e.message }));
      return;
    }
    if (!document.body.contains(body)) return;
    clear(body);

    if (!res.total) {
      body.appendChild(emptyState({ icon: 'puzzle', title: '这个实例还没有模组', desc: '到「模组」页搜索并安装' }));
      return;
    }

    body.appendChild(h('div', { class: 'row-wrap', style: { marginBottom: '12px' } },
      h('span', { class: 'tag' }, `共 ${res.total} 个模组`),
      h('span', { class: `tag ${res.items.length ? 'tag-amber' : (res.checked ? 'tag-green' : '')}` },
        res.items.length
          ? `${res.items.length} 个可更新`
          : (res.checked ? '其余已是最新' : '没有可识别的模组')),
      res.unknown.length ? h('span', { class: 'tag' }, `${res.unknown.length} 个无法识别`) : null,
    ));

    if (!res.items.length) {
      body.appendChild(h('div', { class: 'issue' },
        h('div', { class: 'issue-title' },
          h('span', { class: res.checked ? 'health-ok' : '' }, window.Icons.el(res.checked ? 'check' : 'alert', 14)),
          res.checked ? '没有可用的更新' : '无法自动检查'),
        h('div', { class: 'issue-detail' },
          res.checked
            ? '已装模组在当前游戏版本与加载器下都是最新版本。'
            : '这些文件不在 Modrinth 上，或被改动过，无法自动检查更新。'),
      ));
      return;
    }

    const selected = new Set(res.items.map((i) => i.file));
    const list = h('div', { class: 'list' });
    res.items.forEach((it) => {
      const cb = h('input', {
        type: 'checkbox',
        checked: true,
        onchange: (e) => { if (e.target.checked) selected.add(it.file); else selected.delete(it.file); },
      });
      list.appendChild(h('div', { class: 'list-item' },
        h('div', {
          class: 'item-icon',
          style: it.iconUrl ? { backgroundImage: `url(${it.iconUrl})` } : {},
        }, it.iconUrl ? null : window.Icons.el('puzzle', 18)),
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' },
            it.projectTitle,
            h('span', { class: `tag ${it.versionType === 'release' ? 'tag-green' : 'tag-amber'}` }, it.versionType || 'release'),
            it.dependencies.length ? h('span', { class: 'tag' }, `含 ${it.dependencies.length} 个前置`) : null,
          ),
          h('div', { class: 'item-desc' },
            `${it.currentVersionNumber || '当前'} → ${it.versionNumber || it.versionName || '新版本'}${it.fileSize ? ` · ${formatBytes(it.fileSize)}` : ''}`),
          h('div', { class: 'item-desc mono' }, it.file),
        ),
        h('div', { class: 'item-meta' }, cb),
      ));
    });
    body.appendChild(list);

    if (res.unknown.length) {
      body.appendChild(h('div', { class: 'field-hint' },
        `无法识别的文件（不在 Modrinth 上或被改动过）：${res.unknown.slice(0, 5).map((u) => u.file).join('、')}${res.unknown.length > 5 ? ' 等' : ''}`));
    }
    body.appendChild(h('div', { class: 'field-hint' }, '更新会下载新文件并删除旧文件；新版本需要的必需前置会自动补装。'));

    const footer = document.getElementById('modal-footer');
    clear(footer);
    footer.style.display = 'flex';
    const applyBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        const picks = res.items
          .filter((i) => selected.has(i.file))
          .map((i) => ({ file: i.file, versionId: i.versionId }));
        if (!picks.length) return toast('请先勾选要更新的模组', 'warn');

        applyBtn.disabled = true;
        applyBtn.textContent = '更新中…';
        try {
          const r = await call(window.api.mods.applyUpdates, {
            instanceId: inst.id,
            selections: picks,
            installedProjectIds: res.installedProjectIds,
          });
          toast(`已更新 ${r.updated.length} 个模组${r.depsInstalled.length ? `，另装 ${r.depsInstalled.length} 个前置` : ''}`, 'success', 5000);
          r.failed.forEach((f) => toast(`${f.file} 更新失败：${f.error}`, 'error', 7000));
          close();
          if (view === 'installed') render();
        } catch (e) {
          toast(`更新失败：${e.message}`, 'error', 7000);
          applyBtn.disabled = false;
          applyBtn.textContent = '更新所选';
        } finally {
          window.Core.setProgress(null);
          window.Core.setStatus('就绪');
        }
      },
    }, '更新所选');
    footer.appendChild(h('button', { class: 'btn', onclick: () => close() }, '取消'));
    footer.appendChild(applyBtn);
  }

  window.Pages.resources = {
    render,
    checkUpdates,
    onShow() {
      if (view !== 'installed' && !results) doSearch();
      else render();
    },
  };
})();
