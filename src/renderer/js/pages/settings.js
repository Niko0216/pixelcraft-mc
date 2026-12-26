/* 设置页 */
(function () {
  'use strict';
  const { h, clear, call, toast, state, confirmDialog, openModal, switchEl } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let javaList = [];
  let runtimes = [];
  let inspectInfo = null;

  const COMPONENT_LABEL = {
    'java-runtime-epsilon': 'Java 25（最新，Mojang 官方）',
    'java-runtime-delta': 'Java 21（Mojang 官方）',
    'java-runtime-gamma': 'Java 17（Mojang 官方）',
    'java-runtime-alpha': 'Java 16（Mojang 官方）',
    'jre-legacy': 'Java 8（老版本专用）',
  };

  const SOURCE_LABEL = {
    system: '本机已安装',
    runtime: '已下载的官方运行时',
    custom: '你指定的 Java',
    downloaded: '本次自动下载',
  };

  async function render() {
    root = document.getElementById('page-settings');
    clear(root);

    const s = state.settings;

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '设置'),
        h('div', { class: 'page-desc' }, '主题外观、下载源、Java、内存与启动参数'),
      ),
    ));

    /* ================= 外观 ================= */
    const theme = s.theme || {};
    const currentColor = theme.color || '#4c8dff';
    let mode = theme.mode === 'light' ? 'light' : 'dark';

    const swatchWrap = h('div', { class: 'theme-swatches' });
    const customColor = h('input', {
      type: 'color', class: 'custom-color', value: currentColor,
      title: '自定义主题色',
    });

    function paintSwatches() {
      clear(swatchWrap);
      window.Core.THEME_PRESETS.forEach((p) => {
        swatchWrap.appendChild(h('div', {
          class: 'swatch' + (p.color.toLowerCase() === customColor.value.toLowerCase() ? ' active' : ''),
          style: { background: p.color },
          title: `${p.name} ${p.color}`,
          onclick: () => {
            customColor.value = p.color;
            paintSwatches();
            window.Core.applyTheme({ color: p.color, mode });
          },
        }));
      });
      swatchWrap.appendChild(h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginLeft: '4px' } },
        customColor,
        h('span', { class: 'field-hint', style: { margin: 0 } }, '自定义'),
      ));
    }

    const modeBtns = {};
    function paintModes() {
      Object.entries(modeBtns).forEach(([k, b]) => {
        b.className = k === mode ? 'active' : '';
      });
    }
    const modeWrap = h('div', { class: 'theme-mode' });
    [['dark', '深色'], ['light', '浅色']].forEach(([k, label]) => {
      const b = h('button', {
        onclick: () => {
          mode = k;
          paintModes();
          window.Core.applyTheme({ color: customColor.value, mode });
        },
      }, label);
      modeBtns[k] = b;
      modeWrap.appendChild(b);
    });

    customColor.addEventListener('input', () => {
      paintSwatches();
      window.Core.applyTheme({ color: customColor.value, mode });
    });
    paintSwatches();
    paintModes();

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '外观'),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, '主题颜色'),
        swatchWrap,
        h('div', { class: 'field-hint' }, '点击色块即可实时预览，点底部「保存设置」永久生效'),
      ),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, '明暗模式'),
        modeWrap,
      ),
    ));

    /* ================= 下载 ================= */
    const mirrorSel = h('select', {},
      h('option', { value: 'auto' }, '自动选择最快源（推荐）'),
      h('option', { value: 'bmclapi' }, 'BMCLAPI 国内镜像'),
      h('option', { value: 'official' }, '官方源（piston-meta.mojang.com）'),
    );
    mirrorSel.value = ['auto', 'official', 'bmclapi'].includes(s.mirror) ? s.mirror : 'auto';
    const concInput = h('input', { type: 'number', min: 1, max: 64, value: s.concurrency || 12 });
    const hostConcInput = h('input', { type: 'number', min: 1, max: 32, value: s.hostConcurrency || 8 });
    const proxyInput = h('input', {
      type: 'text',
      value: s.proxy || '',
      placeholder: '例如 http://127.0.0.1:7890（留空跟随系统）',
    });
    const cfKeyInput = h('input', {
      type: 'password',
      value: s.curseforgeKey || '',
      placeholder: '粘贴 CurseForge API Key（留空则 CurseForge 源不可用）',
    });
    let autoFallback = s.autoMirrorFallback !== false;

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '下载'),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '下载源'), mirrorSel,
          h('div', { class: 'field-hint' }, '「自动」会在下载前测速并按实测速度排序，坏源自动降权；国内网络建议保持自动')),
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '并发下载数'), concInput,
          h('div', { class: 'field-hint' }, '建议 8-16，过高可能被限速')),
      ),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, '单主机并发上限'), hostConcInput,
        h('div', { class: 'field-hint' }, '同一站点同时下载数上限；Modrinth 等源超过 8 容易被限流（429）'),
      ),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, '网络代理'), proxyInput,
        h('div', { class: 'field-hint' }, '下载游戏文件、Modrinth 资源时使用；联机与服务器直连不走代理'),
      ),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, 'CurseForge API Key'), cfKeyInput,
        h('div', { class: 'field-hint' },
          '在资源中心与整合包页使用 CurseForge 源搜索、下载时需要它；'
          + '前往 https://console.curseforge.com 免费申请后粘贴到这里。留空则 CurseForge 源不可用，Modrinth 源不受影响。'),
      ),
      h('div', { class: 'field' },
        window.Core.switchEl(autoFallback, (v) => { autoFallback = v; }, '当前源下载失败时，自动换另一个源重试'),
        h('div', { class: 'field-hint' }, '开启后单个文件失败会自动换源并断点续传；关闭则只用所选下载源'),
      ),
    ));

    /* ================= 启动与窗口 ================= */
    let closeAfterLaunch = !!s.closeAfterLaunch;
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '启动与窗口'),
      h('div', { class: 'field' },
        window.Core.switchEl(closeAfterLaunch, (v) => { closeAfterLaunch = v; }, '启动游戏后自动收起启动器窗口'),
        h('div', { class: 'field-hint' }, '游戏退出后重新打开启动器即可看到诊断与日志'),
      ),
      h('div', { class: 'field-hint' },
        '快捷键：Ctrl+K 全局搜索 · Ctrl+L 启动游戏 · Ctrl+1~8 切换页面 · Esc 关闭弹窗'),
    ));

    /* ================= 存档与截图 ================= */
    let autoBackup = !!s.autoBackupBeforeLaunch;
    const keepInput = h('input', { type: 'number', min: 1, max: 50, value: s.backupKeep || 5 });
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '存档与截图'),
      h('div', { class: 'field' },
        window.Core.switchEl(autoBackup, (v) => { autoBackup = v; }, '启动游戏前自动备份所有世界'),
        h('div', { class: 'field-hint' }, '备份保存在游戏目录的 backups 文件夹；手动备份、恢复与截图管理在「存档」页。'),
      ),
      h('div', { class: 'row' },
        h('span', { class: 'field-label', style: { margin: 0 } }, '每个世界保留的自动备份份数'),
        h('div', { style: { width: '90px' } }, keepInput),
        h('button', { class: 'btn btn-sm', onclick: () => window.App.go('worlds') }, '打开存档页'),
      ),
    ));

    /* ================= Java ================= */
    const javaInput = h('input', {
      type: 'text', value: s.javaPath || '',
      placeholder: '例如 C:\\Program Files\\Java\\jdk-21\\bin\\javaw.exe',
    });
    const autoJava = h('input', { type: 'checkbox', checked: s.autoDownloadJava !== false });

    const modeSel = h('select', {},
      h('option', { value: 'auto' }, '自动（推荐）：按游戏版本自动匹配，缺了自动下载'),
      h('option', { value: 'custom' }, '手动：始终使用下面指定的 Java'),
    );
    modeSel.value = s.javaMode === 'custom' ? 'custom' : 'auto';

    const probeInfo = h('div', { class: 'field-hint' });
    const inspectBox = h('div', { class: 'list', style: { marginTop: '10px' } });
    const javaListEl = h('div', { class: 'list', style: { marginTop: '10px' } });

    function renderProbe() {
      const p = javaInput.value.trim();
      probeInfo.style.color = '';
      if (!p) {
        probeInfo.textContent = modeSel.value === 'custom'
          ? '手动模式下必须填写 Java 路径'
          : '留空即可：启动器会按游戏版本自动选择或下载合适的 Java';
        return;
      }
      probeInfo.textContent = '正在检测该路径…';
      call(window.api.java.probe, { path: p })
        .then((info) => {
          probeInfo.textContent = `✓ 可用：Java ${info.major}（${info.version}，${info.arch} 位）`;
          probeInfo.style.color = 'var(--green)';
        })
        .catch((e) => {
          probeInfo.textContent = `✗ ${e.message}`;
          probeInfo.style.color = 'var(--red)';
        });
    }
    javaInput.addEventListener('change', renderProbe);

    function renderInspect() {
      clear(inspectBox);
      if (!inspectInfo) return;
      const info = inspectInfo;

      inspectBox.appendChild(h('div', { class: 'field-label', style: { marginBottom: '6px' } }, '版本对应 Java 检测'));
      inspectBox.appendChild(h('div', { class: 'list-item' },
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' },
            info.versionId ? `版本 ${info.versionId} 需要 Java ${info.need}+` : `已装版本最高需要 Java ${info.need}+`,
            info.satisfied
              ? h('span', { class: 'tag tag-green' }, '已满足')
              : h('span', { class: 'tag tag-amber' }, '缺少')),
          h('div', { class: 'item-desc' }, `对应官方运行时：${COMPONENT_LABEL[info.component] || info.component}`),
          info.satisfied
            ? h('div', { class: 'item-desc' }, `当前来源：${SOURCE_LABEL[info.source] || info.source}`)
            : h('div', { class: 'item-desc' }, '启动游戏时会自动下载，也可点右侧按钮现在下载'),
          info.perVersion && info.perVersion.length
            ? h('div', { class: 'item-desc' }, '各版本需求：'
                + info.perVersion.map((v) => `${v.versionId} → Java ${v.need}`).join('　'))
            : null,
        ),
        h('div', { class: 'item-meta' },
          info.satisfied
            ? h('button', { class: 'btn btn-sm', onclick: refreshInspect }, '重新检测')
            : h('button', {
              class: 'btn btn-sm btn-primary',
              onclick: async () => {
                try {
                  toast(`开始下载 ${COMPONENT_LABEL[info.component] || info.component}`, 'info');
                  await call(window.api.java.download, { component: info.component });
                  toast('Java 运行时下载完成', 'success');
                  await reloadJava();
                } catch (e) { toast(e.message, 'error'); }
              },
            }, `下载 Java ${info.need}`),
        ),
      ));
    }

    function renderJavaList() {
      clear(javaListEl);
      if (!javaList.length && !runtimes.length) {
        javaListEl.appendChild(h('div', { class: 'field-hint' },
          '未检测到本机 Java。不用担心——启动游戏时会自动下载匹配的官方运行时。'));
        return;
      }

      if (javaList.length) {
        javaListEl.appendChild(h('div', { class: 'field-label', style: { margin: '4px 0 6px' } }, '本机已安装的 Java'));
        javaList.forEach((j) => {
          const isCurrent = javaInput.value.trim() === j.path;
          javaListEl.appendChild(h('div', { class: 'list-item' + (isCurrent ? ' selected' : '') },
            h('div', { class: 'item-main' },
              h('div', { class: 'item-title' }, `Java ${j.major}`,
                h('span', { class: 'tag tag-green' }, '本机'),
                isCurrent ? h('span', { class: 'tag tag-blue' }, '当前使用') : null),
              h('div', { class: 'item-desc mono' }, j.path),
            ),
            h('div', { class: 'item-meta' },
              h('button', {
                class: 'btn btn-sm' + (isCurrent ? '' : ' btn-primary'),
                onclick: () => {
                  javaInput.value = j.path;
                  modeSel.value = 'custom';
                  renderProbe();
                  renderJavaList();
                  toast(`已选择 Java ${j.major}，点底部「保存设置」生效`, 'info');
                },
              }, isCurrent ? '已选' : '使用这个'),
            ),
          ));
        });
      }

      if (runtimes.length) {
        javaListEl.appendChild(h('div', { class: 'field-label', style: { margin: '12px 0 6px' } }, '已下载的官方运行时'));
        runtimes.forEach((r) => {
          javaListEl.appendChild(h('div', { class: 'list-item' },
            h('div', { class: 'item-main' },
              h('div', { class: 'item-title' }, COMPONENT_LABEL[r.component] || r.component,
                h('span', { class: 'tag tag-blue' }, '官方运行时')),
              h('div', { class: 'item-desc mono' }, r.path),
            ),
            h('div', { class: 'item-meta' },
              h('button', {
                class: 'btn btn-sm btn-danger',
                onclick: async () => {
                  const ok = await window.Core.confirmDialog({
                    title: '删除 Java 运行时',
                    message: `确定删除 ${COMPONENT_LABEL[r.component] || r.component}？\n\n删除后若再次需要，会重新下载。`,
                    confirmText: '删除',
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await call(window.api.java.removeRuntime, { component: r.component, version: r.version });
                    toast('已删除', 'success');
                    await reloadJava();
                  } catch (e) { toast(e.message, 'error'); }
                },
              }, '删除'),
            ),
          ));
        });
      }
    }

    async function refreshInspect() {
      try {
        inspectInfo = await call(window.api.java.inspect, {});
        renderInspect();
      } catch (e) {
        clear(inspectBox);
        inspectBox.appendChild(h('div', { class: 'field-hint' }, `检测失败：${e.message}`));
      }
    }

    async function reloadJava() {
      try {
        javaList = await call(window.api.java.detect);
        runtimes = await call(window.api.java.runtimes);
      } catch (e) {
        javaList = [];
        runtimes = [];
      }
      renderJavaList();
      await refreshInspect();
    }

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, 'Java'),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, 'Java 选择方式'),
        modeSel,
      ),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, 'Java 路径'),
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, javaInput),
          h('button', {
            class: 'btn',
            onclick: async () => {
              const p = await call(window.api.app.selectFile, {
                title: '选择 java.exe / javaw.exe',
                filters: [{ name: 'Java 可执行文件', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }],
              });
              if (p) {
                javaInput.value = p;
                modeSel.value = 'custom';
                renderProbe();
                renderJavaList();
              }
            },
          }, '浏览…'),
          h('button', {
            class: 'btn btn-ghost',
            onclick: () => {
              javaInput.value = '';
              modeSel.value = 'auto';
              renderProbe();
              renderJavaList();
              toast('已恢复自动选择', 'info');
            },
          }, '恢复自动'),
        ),
        probeInfo,
      ),
      h('label', { class: 'row', style: { gap: '8px', fontSize: '13px', color: 'var(--text-dim)', marginTop: '4px' } },
        autoJava, '缺少合适版本时，自动下载 Mojang 官方 Java 运行时',
      ),
      inspectBox,
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', {
          class: 'btn',
          onclick: async () => {
            try {
              await reloadJava();
              toast(`检测到 ${javaList.length} 个本机 Java、${runtimes.length} 个官方运行时`, 'success');
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '重新检测全部'),
      ),
      javaListEl,
    ));

    /* ================= 内存与参数 ================= */
    const maxMem = h('input', { type: 'number', min: 512, step: 256, value: s.maxMemory || 4096 });
    const minMem = h('input', { type: 'number', min: 256, step: 256, value: s.minMemory || 1024 });
    const jvmArgs = h('textarea', { placeholder: '例如 -XX:+UseG1GC -Dsun.rpc.enableHttpTracing=false' }, s.jvmArgs || '');
    const gameArgs = h('textarea', { placeholder: '例如 --width 1920 --height 1080' }, s.gameArgs || '');

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '内存与启动参数'),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '最大内存 (MB)'), maxMem),
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '初始内存 (MB)'), minMem),
      ),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '额外 JVM 参数'), jvmArgs),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '额外游戏参数'), gameArgs),
    ));

    /* ================= 账号 ================= */
    const AZURE_REGISTER_URL = 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade';
    const MSA_SIGNUP_URL = 'https://signup.live.com/';
    const clientId = h('input', {
      type: 'text',
      value: s.msClientId || '',
      placeholder: 'Azure 应用 (client) ID',
      style: { flex: '1', minWidth: '220px' },
    });
    const clientIdSteps = [
      '用个人微软账号登录 Azure 门户（@outlook.com / @hotmail.com / @live.com；没有就点右边「注册微软账号」免费注册一个）。',
      '点「打开注册页」→ 名称随便填（如 PixelCraft mc）；「支持的账户类型」必须选「任何组织目录中的帐户和个人 Microsoft 帐户」；重定向 URI 可留空 → 点「注册」。',
      '在「概览」页复制「应用程序(客户端) ID」，粘贴到上面的输入框。',
      '左侧「身份验证」→ 拉到底部「高级设置」→ 勾选「允许公共客户端流」→ 点「保存」。',
      '同一页「添加平台」→ 选「移动和桌面应用程序」→ 重定向 URI 填 http://localhost → 点「配置」（只有网页登录需要这步）。',
      '回到启动器点页面底部的「保存设置」，然后去「账号」页点「网页登录（推荐）」或「设备码登录」。',
    ];
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '账号'),
      h('div', { class: 'field' },
        h('label', { class: 'field-label' }, '微软登录 Client ID'),
        h('div', { class: 'row-wrap', style: { gap: '8px', alignItems: 'center' } },
          clientId,
          h('button', {
            class: 'btn btn-sm',
            onclick: () => window.api.app.openExternal(AZURE_REGISTER_URL),
          }, '打开注册页'),
          h('button', {
            class: 'btn btn-sm btn-ghost',
            onclick: () => window.api.app.openExternal(MSA_SIGNUP_URL),
          }, '注册微软账号'),
        ),
        h('div', { class: 'field-hint' },
          '微软要求每个启动器使用自己注册的 Azure 应用（免费，不需要订阅或信用卡）。'
          + '留空则使用启动器内置的 Client ID（如果有）；令牌只保存在本机并加密。'),
        h('div', { class: 'field-hint', style: { marginTop: '8px' } },
          h('div', { style: { marginBottom: '4px' } }, '获取步骤：'),
          ...clientIdSteps.map((t, i) => h('div', { style: { marginBottom: '2px' } }, `${i + 1}. ${t}`)),
        ),
      ),
    ));

    /* ================= 游戏数据目录 ================= */
    const dataRootBox = h('div', { class: 'field' });
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '游戏数据目录'),
      dataRootBox,
    ));

    async function paintDataRoot() {
      let info;
      try {
        info = await call(window.api.paths.info);
      } catch (e) {
        clear(dataRootBox);
        dataRootBox.appendChild(h('div', { class: 'field-hint' }, `读取数据目录失败：${e.message}`));
        return;
      }
      clear(dataRootBox);
      dataRootBox.appendChild(h('div', { class: 'field-label' }, '当前位置'));
      dataRootBox.appendChild(h('div', { class: 'item-desc', style: { wordBreak: 'break-all' } }, info.root));
      dataRootBox.appendChild(h('div', { class: 'field-hint' },
        `占用 ${window.Core.formatBytes(info.size)}。游戏版本（versions）、依赖库（libraries）、资源（assets）、`
        + `实例（instances）、缓存与联机组件都放在这里；配置文件和日志留在原处不动。`
        + (info.onSystemDrive ? '当前在 C 盘，建议改到其它盘。' : '当前不在 C 盘。')));

      const pickBtn = h('button', {
        class: 'btn',
        onclick: async () => {
          const target = await call(window.api.paths.pick);
          if (!target) return;
          const ok = await confirmDialog({
            title: '迁移游戏数据目录',
            message: `将把现有游戏数据搬到：\n${target}\n\n包含 versions、libraries、assets、instances、缓存与联机组件；搬完会自动删除旧目录里的这些数据。`,
            confirmText: '开始迁移',
          });
          if (!ok) return;
          pickBtn.disabled = true;
          try {
            toast('开始迁移，可在任务中心查看进度', 'info', 4000);
            await call(window.api.paths.migrate, { target, removeSource: true });
            toast('迁移完成', 'success', 4000);
            await window.App.refreshAll();
            if (typeof reloadDirs === 'function') await reloadDirs();
            await paintDataRoot();
          } catch (e) {
            toast(`迁移失败：${e.message}`, 'error', 8000);
          } finally {
            pickBtn.disabled = false;
          }
        },
      }, '更改位置…');

      dataRootBox.appendChild(h('div', { class: 'row', style: { marginTop: '8px' } },
        pickBtn,
        h('button', { class: 'btn', onclick: () => call(window.api.paths.open) }, '打开目录'),
      ));
    }
    paintDataRoot();

    /* ================= 游戏目录 ================= */
    const dirBox = h('div', { class: 'list', style: { marginTop: '8px' } });
    let dirState = {
      dirs: state.gameDirs || [],
      activeId: state.activeGameDirId,
      isolation: s.versionIsolation !== false,
    };

    async function reloadDirs() {
      try {
        dirState = await call(window.api.gamedirs.list);
        state.gameDirs = dirState.dirs;
        state.activeGameDirId = dirState.activeId;
        paintDirs();
      } catch (e) {
        clear(dirBox);
        dirBox.appendChild(h('div', { class: 'field-hint' }, `读取游戏目录失败：${e.message}`));
      }
    }

    function renameDir(d) {
      const input = h('input', { type: 'text', value: d.name });
      let close;
      close = openModal({
        title: '重命名游戏目录',
        body: h('div', { class: 'field' }, h('label', { class: 'field-label' }, '名称'), input),
        footer: [
          h('button', { class: 'btn', onclick: () => close() }, '取消'),
          h('button', {
            class: 'btn btn-primary',
            onclick: async () => {
              try {
                await call(window.api.gamedirs.update, { id: d.id, name: input.value.trim() || d.name });
                close();
                toast('已重命名', 'success');
                await reloadDirs();
              } catch (e) { toast(e.message, 'error'); }
            },
          }, '保存'),
        ],
        width: 420,
      });
    }

    async function changeDirPath(d) {
      let target;
      try {
        target = await call(window.api.app.selectDirectory, { title: `选择「${d.name}」的新位置` });
      } catch (e) {
        return toast(e.message, 'error');
      }
      if (!target) return;

      let migrate = true;
      const ok = await confirmDialog({
        title: '更改游戏目录位置',
        message: `将「${d.name}」\n从 ${d.path}\n改到 ${target}\n\n该目录下已有的实例文件如何处理？`,
        confirmText: '应用',
        extra: h('div', { style: { marginTop: '12px' } },
          switchEl(true, (v) => { migrate = v; }, '把现有实例文件迁移到新位置（不勾选则留在原处，新位置为空）'),
        ),
      });
      if (!ok) return;

      try {
        const res = await call(window.api.gamedirs.update, { id: d.id, path: target, migrate });
        toast(migrate ? `位置已更改，迁移 ${res.moved} 项` : '位置已更改（文件保留在原处）', 'success', 4200);
        await reloadDirs();
        await window.App.refreshAll();
      } catch (e) { toast(e.message, 'error'); }
    }

    async function removeDir(d) {
      if (d.instanceCount) return toast('该目录下还有实例，请先删除或移走这些实例', 'warn', 4200);
      let deleteFiles = false;
      const ok = await confirmDialog({
        title: '移除游戏目录',
        message: `确定从列表中移除「${d.name}」吗？\n\n${d.path}`,
        confirmText: '移除',
        danger: true,
        extra: h('div', { style: { marginTop: '12px' } },
          switchEl(false, (v) => { deleteFiles = v; }, '同时删除该目录及其文件（不可恢复）'),
        ),
      });
      if (!ok) return;
      try {
        await call(window.api.gamedirs.remove, { id: d.id, deleteFiles });
        toast('已移除', 'success');
        await reloadDirs();
        await window.App.refreshAll();
      } catch (e) { toast(e.message, 'error'); }
    }

    function paintDirs() {
      clear(dirBox);
      dirState.dirs.forEach((d) => {
        dirBox.appendChild(h('div', { class: 'list-item' + (d.active ? ' selected' : '') },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' },
              d.name,
              d.active ? h('span', { class: 'tag tag-blue' }, '当前') : null,
              h('span', { class: 'tag' }, `${d.instanceCount} 个实例`),
              d.sharedCount ? h('span', { class: 'tag tag-amber' }, `${d.sharedCount} 个共用目录`) : null,
              d.customCount ? h('span', { class: 'tag' }, `${d.customCount} 个自定义目录`) : null,
              !d.exists ? h('span', { class: 'tag tag-red' }, '目录不存在') : (d.writable ? null : h('span', { class: 'tag tag-red' }, '不可写')),
            ),
            h('div', { class: 'item-desc mono' }, d.path),
          ),
          h('div', { class: 'item-meta' },
            d.active ? null : h('button', {
              class: 'btn btn-sm btn-primary',
              onclick: () => window.App.switchGameDir(d.id),
            }, '设为当前'),
            h('button', { class: 'btn btn-sm', onclick: () => renameDir(d) }, '改名'),
            h('button', { class: 'btn btn-sm', onclick: () => changeDirPath(d) }, '更改位置'),
            h('button', { class: 'btn btn-sm btn-ghost', onclick: () => call(window.api.gamedirs.open, d.id) }, '打开'),
            dirState.dirs.length > 1
              ? h('button', { class: 'btn btn-sm btn-danger', onclick: () => removeDir(d) }, '移除')
              : null,
          ),
        ));
      });
    }

    const newDirName = h('input', { type: 'text', placeholder: '名称（可留空，默认用文件夹名）' });
    const addDirBtn = h('button', {
      class: 'btn btn-primary',
      onclick: async () => {
        let p;
        try {
          p = await call(window.api.app.selectDirectory, { title: '选择游戏目录' });
        } catch (e) {
          return toast(e.message, 'error');
        }
        if (!p) return;
        try {
          await call(window.api.gamedirs.add, { name: newDirName.value.trim(), path: p });
          newDirName.value = '';
          toast('已添加游戏目录', 'success');
          await reloadDirs();
          await window.App.refreshAll();
        } catch (e) { toast(e.message, 'error'); }
      },
    }, '选择文件夹并添加');

    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '游戏目录',
        h('span', { class: 'card-sub' }, '实例、存档、模组的存放位置')),
      h('div', { class: 'field-hint' },
        '游戏版本、资源与依赖库始终保存在默认位置；这里管理的是实例所在目录。'
        + '可以添加多个目录并随时切换，也可以给单个实例指定自定义目录。'),
      dirBox,
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('div', { class: 'grow' }, newDirName),
        addDirBtn,
      ),
      h('div', { class: 'field', style: { marginTop: '12px' } },
        switchEl(dirState.isolation, async (v) => {
          try {
            await call(window.api.settings.update, { versionIsolation: v });
            state.settings.versionIsolation = v;
            dirState.isolation = v;
            toast(v ? '已开启版本隔离' : '已关闭版本隔离：未单独指定的实例将共用目录', 'success', 3600);
            await reloadDirs();
            await window.App.refreshAll();
          } catch (e) { toast(e.message, 'error'); }
        }, '版本隔离（默认开启）'),
        h('div', { class: 'field-hint' },
          '开启：每个实例一个独立目录，存档、模组、配置互不影响。'
          + '关闭：未单独指定的实例共用该游戏目录下的 shared 文件夹，模组与存档共享。'
          + '单个实例可在「编辑实例」里单独设置。'),
      ),
    ));
    reloadDirs();

    /* ================= 目录 ================= */
    const info = state.appInfo;
    root.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '目录'),
      info ? [
        kvRow('游戏根目录', info.paths.root),
        kvRow('版本', info.paths.versions),
        kvRow('资源', info.paths.assets),
        kvRow('依赖库', info.paths.libraries),
        kvRow('当前游戏目录', info.paths.gameDir || info.paths.instances),
        kvRow('皮肤库', info.paths.skins),
      ] : null,
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn', onclick: () => info && call(window.api.app.openPath, info.paths.root) }, '打开游戏目录'),
        h('button', { class: 'btn btn-ghost', onclick: () => info && call(window.api.app.openPath, info.paths.logs) }, '打开日志目录'),
        h('button', { class: 'btn btn-ghost', onclick: () => window.App.exportBundle() }, '导出诊断包'),
      ),
      h('div', { class: 'field-hint', style: { marginTop: '10px' } },
        '诊断包会打包日志、崩溃报告与运行环境信息（已脱敏，不含账号令牌），反馈问题时附上它更容易定位。'),
      h('div', { class: 'field-hint', style: { marginTop: '10px' } },
        `PixelCraft mc v${info ? info.version : '-'} · ${info ? `${info.platform}/${info.arch}` : ''}`),
    ));

    /* ================= 保存 ================= */
    root.appendChild(h('div', { class: 'row' },
      h('button', {
        class: 'btn btn-primary btn-lg',
        onclick: async () => {
          const jp = javaInput.value.trim();
          if (modeSel.value === 'custom' && !jp) {
            toast('手动模式下请先指定 Java 路径，或切回自动', 'warn');
            return;
          }
          try {
            await call(window.api.settings.update, {
              mirror: mirrorSel.value,
              concurrency: Number(concInput.value) || 12,
              hostConcurrency: Math.max(1, Math.min(32, Number(hostConcInput.value) || 8)),
              autoMirrorFallback: autoFallback,
              closeAfterLaunch,
              autoBackupBeforeLaunch: autoBackup,
              backupKeep: Math.max(1, Math.min(50, Number(keepInput.value) || 5)),
              proxy: proxyInput.value.trim(),
              curseforgeKey: cfKeyInput.value.trim(),
              javaPath: jp,
              javaMode: modeSel.value,
              autoDownloadJava: autoJava.checked,
              theme: { color: customColor.value, mode },
              maxMemory: Number(maxMem.value) || 4096,
              minMemory: Number(minMem.value) || 1024,
              jvmArgs: jvmArgs.value.trim(),
              gameArgs: gameArgs.value.trim(),
              msClientId: clientId.value.trim(),
            });
            toast('设置已保存', 'success');
            await window.App.refreshAll();
          } catch (e) { toast(e.message, 'error'); }
        },
      }, '保存设置'),
      h('button', {
        class: 'btn btn-ghost btn-lg',
        onclick: () => {
          customColor.value = '#4c8dff';
          mode = 'dark';
          paintSwatches();
          paintModes();
          window.Core.applyTheme({ color: '#4c8dff', mode: 'dark' });
          toast('外观已恢复默认，点「保存设置」生效', 'info');
        },
      }, '恢复默认外观'),
    ));

    renderProbe();
    reloadJava().catch(() => {});
  }

  function kvRow(k, v) {
    return h('div', { class: 'kv' },
      h('span', { class: 'kv-key' }, k),
      h('span', { class: 'kv-val mono' }, v),
    );
  }

  window.Pages.settings = { render, onShow: render };
})();
