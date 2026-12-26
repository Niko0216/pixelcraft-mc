/* 账号页：离线档案 / 微软正版 / 第三方皮肤站 */
(function () {
  'use strict';
  const { h, clear, call, toast, state } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let skinSites = [];
  let msFlow = null;
  let msClient = null; // { loaded, configured, source, clientId }
  let msBusy = false;

  const TYPE_LABEL = { offline: '离线档案', microsoft: '微软正版', yggdrasil: '皮肤站' };
  const TYPE_TAG = { offline: 'tag', microsoft: 'tag-green', yggdrasil: 'tag-blue' };

  function render() {
    root = document.getElementById('page-accounts');
    clear(root);

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '账号'),
        h('div', { class: 'page-desc' }, '离线档案可进单机与离线服务器；正版账号可进所有服务器；皮肤站账号自带皮肤'),
      ),
    ));

    /* ---- 已有账号 ---- */
    const listCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '我的账号', h('span', { class: 'card-sub' }, `${state.accounts.length} 个`)),
    );
    if (!state.accounts.length) {
      listCard.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty-title' }, '还没有账号'),
        h('div', {}, '在下方添加一个离线档案，或登录正版/皮肤站账号'),
      ));
    } else {
      const list = h('div', { class: 'list' });
      state.accounts.forEach((a) => {
        const selected = state.selectedAccount && state.selectedAccount.id === a.id;
        list.appendChild(h('div', {
          class: `list-item ${selected ? 'selected' : ''}`,
          onclick: () => selectAccount(a.id),
        },
          h('div', {
            class: 'item-icon',
            style: { backgroundImage: `url(https://mineskin.eu/helm/${encodeURIComponent(a.name)}/64.png)` },
          }),
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' },
              a.name,
              h('span', { class: `tag ${TYPE_TAG[a.type] || 'tag'}` }, TYPE_LABEL[a.type] || a.type),
              selected ? h('span', { class: 'tag tag-blue' }, '当前使用') : null,
            ),
            h('div', { class: 'item-desc mono' }, a.uuid),
          ),
          h('div', { class: 'item-meta' },
            h('button', {
              class: 'btn btn-sm',
              onclick: (e) => { e.stopPropagation(); openSkinModal(a); },
            }, '皮肤'),
            a.type !== 'offline' ? h('button', {
              class: 'btn btn-sm',
              onclick: async (e) => {
                e.stopPropagation();
                try {
                  if (a.type === 'microsoft') await call(window.api.accounts.msRefresh, a.id);
                  else await call(window.api.accounts.yggRefresh, a.id);
                  toast('令牌已刷新', 'success');
                  await window.App.refreshAll();
                } catch (err) { toast(`刷新失败：${err.message}`, 'error', 6000); }
              },
            }, '刷新') : null,
            h('button', {
              class: 'btn btn-sm btn-danger',
              onclick: async (e) => {
                e.stopPropagation();
                const ok = await window.Core.confirmDialog({
                  title: '移除账号',
                  message: `确定移除账号「${a.name}」吗？`,
                  confirmText: '移除',
                  danger: true,
                });
                if (!ok) return;
                await call(window.api.accounts.remove, a.id);
                toast('账号已移除', 'success');
                await window.App.refreshAll();
              },
            }, '移除'),
          ),
        ));
      });
      listCard.appendChild(list);
    }
    root.appendChild(listCard);

    root.appendChild(h('div', { class: 'grid grid-3' },
      offlineCard(), microsoftCard(), yggCard(),
    ));
  }

  function offlineCard() {
    const input = h('input', { type: 'text', placeholder: '3-16 位字母/数字/下划线', maxlength: 16 });
    return h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '离线档案'),
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        '无需联网验证，可玩单机和允许离线的服务器。UUID 由用户名派生，与主流启动器一致。'),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '用户名'), input),
      h('button', {
        class: 'btn btn-primary',
        onclick: async () => {
          try {
            await call(window.api.accounts.addOffline, input.value.trim());
            toast('离线账号已添加', 'success');
            await window.App.refreshAll();
          } catch (e) { toast(e.message, 'error'); }
        },
      }, '添加'),
    );
  }

  /** 读取 Client ID 来源（内置 / 自定义 / 未配置），拿到后重绘 */
  function ensureMsClient() {
    if (msClient) return;
    msClient = { loaded: false, configured: !!(state.settings.msClientId || '').trim(), source: 'custom' };
    call(window.api.accounts.msClientInfo)
      .then((info) => { msClient = { loaded: true, ...info }; render(); })
      .catch(() => { msClient = { loaded: true, configured: false, source: 'none' }; render(); });
  }

  /** 网页登录：打开微软登录页，授权后自动回到启动器 */
  async function browserLogin() {
    if (msBusy) return;
    msBusy = true;
    render();
    try {
      toast('已打开浏览器，请在网页上完成登录', 'info', 5000);
      await call(window.api.accounts.msBrowserLogin);
      toast('正版登录成功', 'success');
      await window.App.refreshAll();
    } catch (e) {
      toast(`登录失败：${e.message}`, 'error', 7000);
    } finally {
      msBusy = false;
      render();
    }
  }

  /** 设备码登录：显示代码，用户到网页输入 */
  async function deviceStart() {
    if (msBusy) return;
    try {
      msFlow = await call(window.api.accounts.msBegin);
      window.api.app.openExternal(msFlow.verificationUri);
      render();
      pollMs();
    } catch (e) {
      toast(`发起登录失败：${e.message}`, 'error', 6000);
    }
  }

  function microsoftCard() {
    ensureMsClient();
    const info = msClient || {};
    const configured = !!info.configured;
    const card = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '微软正版'),
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        configured
          ? '两种登录方式任选：网页登录会直接打开微软登录页，登录并同意后自动回到启动器；设备码登录需要在网页上输入一次代码。'
          : '能进入所有正版服务器。需要一个 Azure 应用 Client ID（微软要求每个启动器使用自己的应用）。'),
    );

    if (!configured) {
      card.appendChild(h('div', { class: 'field-hint', style: { color: 'var(--amber)', marginBottom: '10px' } },
        '尚未配置 Client ID，请到「设置 → 账号」填写后再登录。'));
      card.appendChild(h('button', { class: 'btn', onclick: () => window.App.go('settings') }, '去设置'));
      return card;
    }

    if (!msFlow) {
      card.appendChild(h('div', { class: 'row-wrap' },
        h('button', { class: 'btn btn-primary', onclick: browserLogin },
          msBusy ? '等待网页登录…' : '网页登录（推荐）'),
        h('button', { class: 'btn', onclick: deviceStart }, '设备码登录'),
      ));
      card.appendChild(h('div', { class: 'field-hint', style: { marginTop: '8px' } },
        info.source === 'builtin' ? '当前使用启动器内置的 Client ID。' : '当前使用你在「设置 → 账号」里填写的 Client ID。'));
      return card;
    }

    card.appendChild(h('div', { class: 'field-label' }, '在浏览器中打开下面的地址并输入代码：'));
    card.appendChild(h('div', { class: 'room-code', style: { fontSize: '20px' } }, msFlow.userCode));
    card.appendChild(h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
      h('button', {
        class: 'btn btn-sm',
        onclick: () => window.api.app.openExternal(msFlow.verificationUri),
      }, '打开验证页'),
      h('button', {
        class: 'btn btn-sm btn-ghost',
        onclick: async () => { await call(window.api.app.copy, msFlow.userCode); toast('代码已复制', 'success'); },
      }, '复制代码'),
      h('button', {
        class: 'btn btn-sm btn-danger',
        onclick: () => { msFlow = null; render(); },
      }, '取消'),
    ));
    card.appendChild(h('div', { class: 'field-hint', style: { marginTop: '10px' } }, '完成授权后会自动登录…'));
    return card;
  }

  async function pollMs() {
    if (!msFlow) return;
    try {
      await call(window.api.accounts.msPoll, {
        deviceCode: msFlow.deviceCode,
        interval: msFlow.interval,
        expiresIn: msFlow.expiresIn,
      });
      msFlow = null;
      toast('正版登录成功', 'success');
      await window.App.refreshAll();
    } catch (e) {
      toast(`登录失败：${e.message}`, 'error', 7000);
      msFlow = null;
      render();
    }
  }

  function yggCard() {
    const siteSel = h('select', {},
      skinSites.map((s) => h('option', { value: s.url }, s.name)),
      h('option', { value: '__custom__' }, '自定义 API 地址…'),
    );
    const customInput = h('input', { type: 'text', placeholder: 'https://example.com/api/yggdrasil', style: { display: 'none', marginTop: '8px' } });
    siteSel.onchange = () => {
      customInput.style.display = siteSel.value === '__custom__' ? 'block' : 'none';
    };
    const user = h('input', { type: 'text', placeholder: '用户名或邮箱' });
    const pass = h('input', { type: 'password', placeholder: '密码' });

    return h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '皮肤站账号'),
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        '使用 Yggdrasil 协议的皮肤站账号登录，启动时会自动注入 authlib-injector，自带皮肤与披风。'),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '皮肤站'), siteSel, customInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '账号'), user),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '密码'), pass),
      h('button', {
        class: 'btn btn-primary',
        onclick: async () => {
          const apiRoot = siteSel.value === '__custom__' ? customInput.value.trim() : siteSel.value;
          if (!apiRoot) return toast('请填写 API 地址', 'warn');
          try {
            await call(window.api.accounts.yggLogin, {
              apiRoot,
              username: user.value.trim(),
              password: pass.value,
            });
            toast('皮肤站登录成功', 'success');
            pass.value = '';
            await window.App.refreshAll();
          } catch (e) { toast(`登录失败：${e.message}`, 'error', 7000); }
        },
      }, '登录'),
    );
  }

  /* ---------- 皮肤管理弹窗 ---------- */

  const MODEL_LABEL = { classic: '经典模型', slim: '纤细模型' };
  let skinSession = null;

  /** 弹窗内的操作按钮：请求期间禁用，避免重复点击 */
  function actionBtn(label, cls, handler) {
    const btn = h('button', { class: `btn ${cls}` }, label);
    btn.addEventListener('click', async () => {
      const s = skinSession;
      if (btn.disabled || !s || s.busy) return;
      btn.disabled = true;
      s.busy = true;
      try {
        await handler();
      } catch (e) {
        toast(e.message || '操作失败', 'error', 6000);
      } finally {
        s.busy = false;
        btn.disabled = false;
      }
    });
    return btn;
  }

  /** 打开皮肤管理弹窗 */
  function openSkinModal(account) {
    const s = {
      account,
      info: null,
      site: null,
      siteError: '',
      library: [],
      loading: true,
      failed: '',
      pending: null, // 等待选模型的本地皮肤 { file, label }
      busy: false,
    };
    skinSession = s;
    paintSkinModal(s);
    loadSkinSession(s);
  }

  /** 按会话状态重绘弹窗（同一弹窗内切换视图） */
  function paintSkinModal(s) {
    if (skinSession !== s) return;
    const body = h('div', {});
    if (s.loading) {
      body.appendChild(h('div', { class: 'skin-modal-loading' }, '加载中…'));
    } else if (!s.info) {
      body.appendChild(h('div', { class: 'field-hint' }, `读取皮肤信息失败：${s.failed || '未知错误'}`));
    } else if (s.pending) {
      body.appendChild(modelStep(s));
    } else {
      body.appendChild(currentSkinSection(s));
      if (s.info.type === 'microsoft') body.appendChild(capeSection(s));
      if (s.info.type === 'yggdrasil') body.appendChild(siteSkinSection(s));
      body.appendChild(librarySection(s));
    }

    let close;
    close = window.Core.openModal({
      title: `皮肤管理 · ${s.account.name}`,
      body,
      footer: [h('button', { class: 'btn', onclick: () => close() }, '关闭')],
      width: 860,
      onClose: () => { if (skinSession === s) skinSession = null; },
    });
  }

  /** 读皮肤信息；皮肤站再读站内皮肤列表；最后读本地皮肤库 */
  async function loadSkinSession(s) {
    if (skinSession !== s) return;
    s.loading = true;
    paintSkinModal(s);
    try {
      s.info = await call(window.api.accounts.skinInfo, { accountId: s.account.id });
      s.failed = '';
    } catch (e) {
      s.info = null;
      s.failed = e.message;
      s.loading = false;
      paintSkinModal(s);
      toast(e.message, 'error', 6000);
      return;
    }

    s.site = null;
    s.siteError = '';
    if (s.info.type === 'yggdrasil') {
      try {
        s.site = await call(window.api.accounts.yggSiteSkins, { accountId: s.account.id });
      } catch (e) {
        s.siteError = e.message;
        toast(e.message, 'error', 6000);
      }
    }
    try {
      s.library = await call(window.api.skins.list);
    } catch (e) {
      s.library = [];
    }
    s.loading = false;
    paintSkinModal(s);
  }

  /** 操作成功后的统一收尾：提示 → 重新读皮肤信息刷新弹窗 → 刷新账号列表 */
  async function afterChange(s, message) {
    toast(message, 'success', 5000);
    await loadSkinSession(s);
    await window.App.refreshAll();
  }

  /** 当前皮肤预览地址：远程直连，本地文件转 file:// */
  function currentSkinSrc(s) {
    const info = s.info;
    if (info.type === 'offline') {
      const it = s.library.find((x) => x.file === info.skinFile);
      return it ? `file://${it.path.replace(/\\/g, '/')}` : null;
    }
    return info.skin ? info.skin.url : null;
  }

  function currentSkinSection(s) {
    const info = s.info;
    const src = currentSkinSrc(s);
    const model = info.type === 'offline' ? info.skinModel : (info.skin ? info.skin.model : null);
    const cape = info.type === 'yggdrasil' ? info.cape : null;

    const actions = h('div', { class: 'row-wrap', style: { marginTop: '12px' } });
    if (info.type === 'microsoft') {
      actions.appendChild(actionBtn('上传本地皮肤…', 'btn-sm', () => importLocalSkin(s)));
      actions.appendChild(actionBtn('恢复默认皮肤', 'btn-sm btn-danger', () => resetSkin(s)));
    } else if (info.type === 'yggdrasil') {
      actions.appendChild(h('button', {
        class: 'btn btn-sm',
        onclick: () => window.api.app.openExternal(info.origin),
      }, '打开皮肤站'));
    } else {
      actions.appendChild(actionBtn('导入本地皮肤…', 'btn-sm', () => importLocalSkin(s)));
    }

    return h('div', { class: 'skin-modal-section' },
      h('div', { class: 'card-title' }, '当前皮肤'),
      h('div', { class: 'skin-now' },
        src ? h('img', { class: 'skin-now-img', src }) : h('div', { class: 'skin-now-img skin-none' }, '暂无皮肤'),
        cape ? h('img', { class: 'skin-now-cape', src: cape }) : null,
        h('div', { class: 'grow' },
          h('div', { class: 'row-wrap' },
            src ? h('span', { class: 'tag tag-blue' }, MODEL_LABEL[model] || MODEL_LABEL.classic) : null,
            cape ? h('span', { class: 'tag tag-amber' }, '有披风') : null,
          ),
          actions,
        ),
      ),
    );
  }

  /** 正版披风列表 */
  function capeSection(s) {
    const info = s.info;
    const capes = info.capes || [];
    const sec = h('div', { class: 'skin-modal-section' },
      h('div', { class: 'card-title' }, '披风', h('span', { class: 'card-sub' }, `${capes.length} 款`)),
    );
    if (!capes.length) {
      sec.appendChild(h('div', { class: 'field-hint' }, '这个账号没有披风'));
      return sec;
    }

    const grid = h('div', { class: 'skin-grid' });
    capes.forEach((c) => {
      const active = c.state === 'ACTIVE' || (!!info.activeCapeId && c.id === info.activeCapeId);
      const enableBtn = actionBtn('启用', 'btn-sm btn-primary', () => enableCape(s, c.id));
      if (active) enableBtn.disabled = true;
      grid.appendChild(h('div', { class: 'skin-card' },
        h('img', { class: 'skin-preview skin-cape-preview', src: c.url, loading: 'lazy' }),
        h('div', { class: 'skin-name' }, c.alias || '未命名披风'),
        h('div', { class: 'skin-sub' }, active ? '使用中' : '未使用'),
        h('div', { class: 'row', style: { marginTop: '8px', justifyContent: 'center' } },
          active ? h('span', { class: 'tag tag-green' }, '使用中') : null,
          enableBtn,
        ),
      ));
    });
    sec.appendChild(grid);

    if (info.activeCapeId) {
      sec.appendChild(h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
        actionBtn('移除披风', 'btn-sm btn-danger', () => removeCape(s)),
      ));
    }
    return sec;
  }

  /** 皮肤站站内皮肤列表 */
  function siteSkinSection(s) {
    const site = s.site;
    const sec = h('div', { class: 'skin-modal-section' },
      h('div', { class: 'card-title' }, '站内皮肤'),
    );
    if (s.siteError) {
      sec.appendChild(h('div', { class: 'field-hint' }, `读取站内皮肤列表失败：${s.siteError}`));
      return sec;
    }
    if (!site || !site.supported) {
      sec.appendChild(h('div', { class: 'field-hint' }, '该皮肤站没有公开的站内皮肤列表接口，请在网站切换皮肤'));
      return sec;
    }
    const skins = site.skins || [];
    if (!skins.length) {
      sec.appendChild(h('div', { class: 'field-hint' }, '这个账号在皮肤站还没有皮肤'));
      return sec;
    }

    const grid = h('div', { class: 'skin-grid' });
    skins.forEach((it) => {
      grid.appendChild(h('div', { class: 'skin-card' },
        it.url
          ? h('img', { class: 'skin-preview', src: it.url, loading: 'lazy' })
          : h('div', { class: 'skin-preview skin-none' }, '无预览'),
        h('div', { class: 'skin-name' }, it.name || '未命名皮肤'),
        h('div', { class: 'row', style: { marginTop: '8px', justifyContent: 'center' } },
          actionBtn('设为当前', 'btn-sm btn-primary', () => applySiteSkin(s, it.id, site.endpoint)),
        ),
      ));
    });
    sec.appendChild(grid);
    return sec;
  }

  /** 本地皮肤库 */
  function librarySection(s) {
    const sec = h('div', { class: 'skin-modal-section' },
      h('div', { class: 'card-title' }, '从本地皮肤库选择', h('span', { class: 'card-sub' }, `${s.library.length} 款`)),
    );
    if (s.info.type === 'yggdrasil') {
      sec.appendChild(h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        '皮肤站账号只能改本机显示，改不了站内皮肤'));
    }
    if (!s.library.length) {
      sec.appendChild(h('div', { class: 'field-hint' }, '皮肤库是空的，可以到「皮肤」页导入或下载皮肤'));
      return sec;
    }

    const grid = h('div', { class: 'skin-grid' });
    s.library.forEach((it) => {
      const label = it.file.replace(/\.png$/i, '');
      grid.appendChild(h('div', { class: 'skin-card' },
        h('img', { class: 'skin-preview', src: `file://${it.path.replace(/\\/g, '/')}`, loading: 'lazy' }),
        h('div', { class: 'skin-name' }, label.slice(0, 20)),
        h('div', { class: 'skin-sub' }, `${it.width}×${it.height}`),
        h('div', { class: 'row', style: { marginTop: '8px', justifyContent: 'center' } },
          actionBtn('应用', 'btn-sm btn-primary', () => { s.pending = { file: it.file, label }; paintSkinModal(s); }),
        ),
      ));
    });
    sec.appendChild(grid);
    return sec;
  }

  /** 选模型后应用本地皮肤 */
  function modelStep(s) {
    return h('div', { class: 'skin-modal-section' },
      h('div', { class: 'card-title' }, '选择皮肤模型'),
      h('div', { class: 'field-hint' }, `把「${s.pending.label}」应用到账号「${s.account.name}」，请选择模型：`),
      h('div', { class: 'row-wrap', style: { marginTop: '14px' } },
        actionBtn('经典模型（Steve，4 像素手臂）', 'btn-primary', () => applyLocalSkin(s, 'classic')),
        actionBtn('纤细模型（Alex，3 像素手臂）', 'btn-primary', () => applyLocalSkin(s, 'slim')),
        h('button', { class: 'btn', onclick: () => { s.pending = null; paintSkinModal(s); } }, '取消'),
      ),
    );
  }

  /** 选文件 → 选模型 → 应用（正版为上传，离线/皮肤站只改本机显示） */
  async function importLocalSkin(s) {
    const file = await call(window.api.skins.import);
    if (!file) return;
    s.pending = { file, label: file.replace(/\.png$/i, '') };
    paintSkinModal(s);
  }

  async function applyLocalSkin(s, model) {
    const res = await call(window.api.skins.apply, { accountId: s.account.id, file: s.pending.file, model });
    s.pending = null;
    await afterChange(s, (res && res.message) || '皮肤已应用');
  }

  async function enableCape(s, capeId) {
    await call(window.api.accounts.setCape, { accountId: s.account.id, capeId });
    await afterChange(s, '披风已启用');
  }

  async function removeCape(s) {
    await call(window.api.accounts.clearCape, { accountId: s.account.id });
    await afterChange(s, '披风已移除');
  }

  async function applySiteSkin(s, skinId, endpoint) {
    await call(window.api.accounts.yggSiteApplySkin, { accountId: s.account.id, skinId, endpoint });
    await afterChange(s, '站内皮肤已切换');
  }

  async function resetSkin(s) {
    const ok = await window.Core.confirmDialog({
      title: '恢复默认皮肤',
      message: `确定把「${s.account.name}」的皮肤恢复成默认皮肤吗？当前皮肤会被移除。`,
      confirmText: '恢复默认',
      danger: true,
    });
    if (skinSession !== s) return;
    if (!ok) {
      paintSkinModal(s);
      return;
    }
    try {
      await call(window.api.accounts.resetSkin, { accountId: s.account.id });
    } catch (e) {
      paintSkinModal(s);
      throw e;
    }
    await afterChange(s, '已恢复默认皮肤');
  }

  async function selectAccount(id) {
    await call(window.api.accounts.select, id);
    await window.App.refreshAll();
  }

  window.Pages.accounts = {
    render,
    async onShow() {
      try {
        skinSites = await call(window.api.accounts.skinSites);
      } catch (e) { skinSites = []; }
      render();
    },
  };
})();
