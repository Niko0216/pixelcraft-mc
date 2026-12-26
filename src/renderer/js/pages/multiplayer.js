/* 联机页：陶瓦联机 / EasyTier 高级组网 / 服务器列表 */
(function () {
  'use strict';
  const { h, clear, call, toast, state, copy, emptyState, openModal } = window.Core;
  window.Pages = window.Pages || {};

  let root = null;
  let tab = 'terracotta';
  let tcState = null;
  let tcLog = [];
  let etRunning = false;
  let etPeers = [];
  let etNode = null;
  let etLog = [];
  let serverList = [];
  let serverPings = {};
  let nodeLatency = {};
  let testingNodes = false;

  const DIFF = { UNKNOWN: '未知', EASIEST: '极易', SIMPLE: '简单', MEDIUM: '中等', TOUGH: '困难' };
  const EXC = {
    0: '无法连接到房主', 1: '房主连接被重置', 2: '房客端 EasyTier 崩溃',
    3: '房主端 EasyTier 崩溃', 4: '无法连接到 Minecraft 服务器', 5: '联机协议响应无效',
  };
  const STATE_TEXT = {
    waiting: '待机中', 'host-scanning': '正在等待游戏开放局域网…', 'host-starting': '正在建立房间…',
    'host-ok': '房间已就绪', 'guest-connecting': '正在连接房间…', 'guest-starting': '正在建立连接…',
    'guest-ok': '已加入房间', exception: '发生错误',
  };

  function render() {
    root = document.getElementById('page-multiplayer');
    if (!root) return;
    clear(root);

    root.appendChild(h('div', { class: 'page-header' },
      h('div', {},
        h('h2', { class: 'page-title' }, '联机'),
        h('div', { class: 'page-desc' }, '陶瓦联机：创建房间拿到邀请码，朋友输入即可加入；EasyTier：自建虚拟局域网；服务器：直连与延迟测试'),
      ),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: runDiagnose }, '联机自检'),
      ),
    ));

    root.appendChild(h('div', { class: 'tabs' },
      tabBtn('terracotta', '陶瓦联机'),
      tabBtn('easytier', 'EasyTier 组网'),
      tabBtn('servers', '服务器列表'),
    ));

    if (tab === 'terracotta') renderTerracotta();
    else if (tab === 'easytier') renderEasyTier();
    else renderServers();
  }

  function tabBtn(id, label) {
    return h('button', {
      class: `tab ${tab === id ? 'active' : ''}`,
      onclick: () => {
        tab = id;
        render();
        if (id === 'servers') loadServers();
        if (id === 'easytier') refreshEt();
      },
    }, label);
  }

  /* ================= 陶瓦 ================= */

  function tcDot() {
    if (!tcState || !tcState.running) return 'state-dot';
    const st = tcState.state && tcState.state.state;
    if (st === 'exception') return 'state-dot err';
    if (st === 'waiting') return 'state-dot on';
    return 'state-dot busy';
  }

  function tcStatusText() {
    if (!tcState || !tcState.running) return '联机核心未启动';
    const st = tcState.state && tcState.state.state;
    return STATE_TEXT[st] || st || '运行中';
  }

  function renderTerracotta() {
    const st = tcState && tcState.state ? tcState.state : null;
    const running = tcState && tcState.running;
    const playerName = state.selectedAccount ? state.selectedAccount.name : '';

    const card = h('div', { class: 'card' },
      h('div', { class: 'card-title' },
        '陶瓦联机',
        h('span', { class: 'state-pill' }, h('span', { class: tcDot() }), tcStatusText()),
        h('span', { class: 'spacer' }),
        running
          ? h('button', { class: 'btn btn-sm btn-danger', onclick: async () => {
            await call(window.api.tc.stop);
            tcState = { running: false };
            toast('联机核心已关闭', 'info');
            render();
          } }, '关闭核心')
          : h('button', { class: 'btn btn-sm btn-primary', onclick: async () => {
            try {
              window.Core.setStatus('正在启动联机核心…', true);
              tcState = await call(window.api.tc.start);
              toast('联机核心已启动', 'success');
              render();
            } catch (e) {
              toast(`启动失败：${e.message}`, 'error', 6000);
            } finally { window.Core.setProgress(null); window.Core.setStatus('就绪'); }
          } }, '启动核心'),
      ),
      h('div', { class: 'field-hint' },
        '陶瓦基于 EasyTier 做 P2P 组网，无需公网 IP 和端口映射。房主先进游戏「对局域网开放」，加入者凭邀请码进房间。'),
    );

    if (!running) {
      card.appendChild(h('div', { class: 'steps' },
        step(1, '点击「启动核心」，首次会自动下载陶瓦联机核心（约 10 MB）'),
        step(2, '房主点「创建房间」，然后在游戏里进入单人世界 → Esc → 对局域网开放'),
        step(3, '把生成的邀请码发给朋友，朋友输入邀请码点「加入房间」'),
        step(4, '加入者在游戏「多人游戏 → 直接连接」里输入显示的地址即可'),
      ));
    }

    /* 房主 */
    const hostCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '我是房主'),
      h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        '创建房间后，在游戏里把世界「对局域网开放」，陶瓦会自动发现端口并生成邀请码。'),
      h('div', { class: 'row-wrap' },
        h('button', {
          class: 'btn btn-primary',
          onclick: async () => {
            try {
              await call(window.api.tc.host, { player: playerName });
              toast('已开始扫描局域网世界，请在游戏中开放局域网', 'info', 5000);
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '创建房间'),
        st && st.room ? h('button', { class: 'btn', onclick: () => call(window.api.tc.reset) }, '重置房间') : null,
      ),
    );

    if (st && st.room) {
      hostCard.appendChild(h('div', { style: { marginTop: '14px' } },
        h('div', { class: 'field-label' }, '邀请码（发给朋友）'),
        h('div', { class: 'room-code' }, st.room),
        h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
          h('button', {
            class: 'btn btn-sm',
            onclick: () => copy(st.room, '邀请码已复制'),
          }, '复制邀请码'),
          h('button', {
            class: 'btn btn-sm btn-primary',
            onclick: () => copy(
              `来我的世界一起玩！\n1. 打开 PixelCraft mc 启动器 → 联机 → 陶瓦联机 → 启动核心\n2. 在「加入好友」里粘贴邀请码：${st.room}\n3. 点「加入房间」，然后在游戏「多人游戏 → 直接连接」里填启动器上显示的地址`,
              '加入说明已复制',
            ),
          }, '复制加入说明'),
        ),
      ));
    }

    /* 房客 */
    const guestCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '加入好友'),
      h('div', { class: 'row-wrap' },
        h('div', { class: 'grow', style: { minWidth: '220px' } },
          h('input', {
            type: 'text',
            id: 'room-input',
            placeholder: '输入房主给的邀请码，例如 U/YNZE-U61D-2206-HXRG',
            onkeydown: (e) => { if (e.key === 'Enter') joinRoom(); },
          }),
        ),
        h('button', { class: 'btn btn-primary', onclick: joinRoom }, '加入房间'),
      ),
    );

    if (st && st.url) {
      guestCard.appendChild(h('div', { style: { marginTop: '14px' } },
        h('div', { class: 'field-label' }, '服务器地址（在游戏「直接连接」里输入）'),
        h('div', { class: 'room-code' }, st.url),
        h('div', { class: 'row-wrap', style: { marginTop: '10px' } },
          h('button', {
            class: 'btn btn-sm',
            onclick: () => copy(st.url, '地址已复制'),
          }, '复制地址'),
          h('button', {
            class: 'btn btn-sm btn-primary',
            onclick: async () => {
              const inst = state.selectedInstance;
              if (!inst) return toast('请先选择实例', 'warn');
              if (!state.selectedAccount) return toast('请先选择账号', 'warn');
              try {
                const res = await call(window.api.instances.launch, { id: inst.id, server: st.url });
                window.Core.trackTask(res.taskId, '启动');
                state.gameRunning = true;
                toast('已启动游戏并加入房间', 'success');
              } catch (e) { toast(`启动失败：${e.message}`, 'error', 6000); }
            },
          }, '启动游戏并加入'),
        ),
      ));
    }

    if (st && st.difficulty) {
      guestCard.appendChild(h('div', { class: 'field-hint', style: { marginTop: '10px' } },
        `连接难度：${DIFF[st.difficulty] || st.difficulty}（越低越容易直连成功）`));
    }

    if (st && st.state === 'exception') {
      guestCard.appendChild(h('div', { class: 'field-hint', style: { marginTop: '10px', color: 'var(--red)' } },
        `错误：${EXC[st.type] || st.type}`));
    }

    /* 成员 */
    let memberCard = null;
    if (st && st.profiles && st.profiles.length) {
      memberCard = h('div', { class: 'card' },
        h('div', { class: 'card-title' }, '房间成员', h('span', { class: 'card-sub' }, `${st.profiles.length} 人`)),
      );
      const list = h('div', { class: 'list' });
      st.profiles.forEach((p) => {
        list.appendChild(h('div', { class: 'list-item' },
          h('div', { class: 'item-icon' }, p.kind === 'HOST' ? '👑' : '🙂'),
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title' }, p.name || '未知玩家',
              h('span', { class: `tag ${p.kind === 'HOST' ? 'tag-amber' : 'tag-blue'}` }, p.kind === 'HOST' ? '房主' : '成员')),
            h('div', { class: 'item-desc' }, `${p.vendor || '未知客户端'}`),
          ),
          h('div', { class: 'item-meta' },
            h('button', {
              class: 'btn btn-sm btn-ghost',
              onclick: () => copy(p.name || '', '已复制名称'),
            }, '复制名称'),
          ),
        ));
      });
      memberCard.appendChild(list);
    }

    /* 节点与日志 */
    const nodeCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '联机节点',
        h('span', { class: 'card-sub' }, '内置公共节点 + 自定义'),
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'btn btn-sm',
          disabled: testingNodes,
          onclick: testNodes,
        }, testingNodes ? '测速中…' : '测速'),
      ),
    );
    nodeCard.appendChild(h('div', { class: 'field-hint' }, '默认使用陶瓦内置的公共节点；如果你有自己的 EasyTier 节点，可在此添加作为补充。测速结果仅供判断网络质量，不影响实际连接。'));
    const nodeList = h('div', { class: 'list', style: { marginTop: '10px' } });
    nodeCard.appendChild(nodeList);

    function latencyTag(n) {
      const r = nodeLatency[n];
      if (!r) return h('span', { class: 'tag' }, '未测速');
      if (!r.ok) return h('span', { class: 'tag tag-red' }, r.error || '不可用');
      const cls = r.latency < 120 ? 'tag-green' : (r.latency < 300 ? 'tag-amber' : 'tag-red');
      return h('span', { class: `tag ${cls}` }, `${r.latency} ms`);
    }

    call(window.api.tc.nodes).then(({ defaults, custom }) => {
      clear(nodeList);
      const all = [
        ...defaults.map((n) => ({ node: n, builtin: true })),
        ...custom.map((n, idx) => ({ node: n, builtin: false, idx })),
      ];
      all.forEach((item) => {
        nodeList.appendChild(h('div', { class: 'list-item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title mono', style: { fontSize: '12.5px' } }, item.node),
          ),
          h('div', { class: 'item-meta' },
            latencyTag(item.node),
            h('span', { class: item.builtin ? 'tag' : 'tag tag-blue' }, item.builtin ? '内置' : '自定义'),
            item.builtin ? null : h('button', {
              class: 'btn btn-sm btn-danger',
              onclick: async () => {
                const next = custom.filter((_, i) => i !== item.idx);
                await call(window.api.tc.setNodes, next);
                toast('已移除节点', 'success');
                render();
              },
            }, '移除'),
          ),
        ));
      });
    }).catch(() => {});

    nodeCard.appendChild(h('div', { class: 'row', style: { marginTop: '10px' } },
      h('div', { class: 'grow' }, h('input', { type: 'text', id: 'node-input', placeholder: 'tcp://your-node:11010' })),
      h('button', {
        class: 'btn',
        onclick: async () => {
          const val = document.getElementById('node-input').value.trim();
          if (!val) return;
          const { custom } = await call(window.api.tc.nodes);
          await call(window.api.tc.setNodes, [...custom, val]);
          toast('节点已添加', 'success');
          render();
        },
      }, '添加节点'),
    ));

    const logCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '联机日志',
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'btn btn-sm btn-ghost',
          onclick: async () => {
            const log = await call(window.api.tc.log);
            openModal({
              title: '陶瓦联机日志',
              body: h('div', { class: 'log-panel', style: { height: '400px' } }, log || '（暂无日志）'),
              width: 780,
            });
          },
        }, '查看完整日志'),
      ),
    );
    const logEl = h('div', { class: 'log-panel', style: { height: '180px' } });
    tcLog.slice(-120).forEach((l) => logEl.appendChild(h('div', { class: 'log-line log-stdout' }, l)));
    logEl.scrollTop = logEl.scrollHeight;
    logCard.appendChild(logEl);

    root.appendChild(card);
    root.appendChild(h('div', { class: 'grid grid-2' }, hostCard, guestCard));
    if (memberCard) root.appendChild(memberCard);
    root.appendChild(h('div', { class: 'grid grid-2' }, nodeCard, logCard));
  }

  function step(n, text) {
    return h('div', { class: 'step' }, h('span', { class: 'step-num' }, n), h('span', {}, text));
  }

  async function testNodes() {
    testingNodes = true;
    render();
    try {
      const list = await call(window.api.tc.testNodes, {});
      nodeLatency = {};
      list.forEach((r) => { nodeLatency[r.endpoint] = r; });
      const ok = list.filter((r) => r.ok);
      toast(ok.length ? `测速完成：${ok.length}/${list.length} 个节点可用，最快 ${ok[0].latency} ms` : '所有节点都连不上，请检查网络', ok.length ? 'success' : 'error', 4000);
    } catch (e) {
      toast(`测速失败：${e.message}`, 'error');
    } finally {
      testingNodes = false;
      render();
    }
  }

  async function runDiagnose() {
    const body = h('div', {}, h('div', { class: 'skeleton', style: { height: '110px' } }));
    let close;
    close = openModal({ title: '联机环境自检', body, width: 560 });
    try {
      const res = await call(window.api.tc.diagnose);
      clear(body);
      body.appendChild(h('div', { class: 'field-hint', style: { marginBottom: '10px' } },
        res.ok ? '一切正常，可以开始联机。' : '发现以下问题，可能会影响联机：'));
      res.items.forEach((it) => {
        body.appendChild(h('div', {
          class: `issue ${it.ok ? '' : 'error'}`,
          style: { marginBottom: '9px' },
        },
          h('div', { class: 'issue-title' },
            h('span', { style: { color: it.ok ? 'var(--green)' : 'var(--red)' } }, it.ok ? '✓' : '✕'),
            it.name,
          ),
          h('div', { class: 'issue-detail' }, it.message),
        ));
      });
      if (res.nodes && res.nodes.length) {
        const list = h('div', { class: 'list', style: { marginTop: '10px' } });
        res.nodes.forEach((n) => {
          list.appendChild(h('div', { class: 'list-item' },
            h('div', { class: 'item-main' }, h('div', { class: 'item-title mono', style: { fontSize: '12px' } }, n.endpoint)),
            h('div', { class: 'item-meta' },
              h('span', { class: `tag ${n.ok ? 'tag-green' : 'tag-red'}` }, n.ok ? `${n.latency} ms` : (n.error || '不可用')),
            ),
          ));
        });
        body.appendChild(h('div', { class: 'card-title', style: { marginTop: '14px' } }, '公共节点延迟'));
        body.appendChild(list);
      }
    } catch (e) {
      clear(body);
      body.appendChild(emptyState({ icon: '⚠', title: '自检失败', desc: e.message }));
    }
  }

  async function joinRoom() {
    const input = document.getElementById('room-input');
    const room = input ? input.value.trim() : '';
    if (!room) return toast('请输入邀请码', 'warn');
    try {
      await call(window.api.tc.join, { room, player: state.selectedAccount ? state.selectedAccount.name : '' });
      toast('正在加入房间…', 'info');
    } catch (e) {
      toast(`加入失败：${e.message}`, 'error', 6000);
    }
  }

  function onTcEvent(ev) {
    if (ev.type === 'state') {
      tcState = { running: true, state: ev.state };
      if (tab === 'terracotta') render();
    } else if (ev.type === 'log') {
      tcLog.push(ev.text.replace(/\n$/, ''));
      if (tcLog.length > 400) tcLog.splice(0, 200);
    } else if (ev.type === 'exception') {
      toast(`联机错误：${ev.text}`, 'error', 6000);
    } else if (ev.type === 'exit') {
      tcState = { running: false };
      if (tab === 'terracotta') render();
    } else if (ev.type === 'error') {
      toast(ev.text, 'error');
    }
  }

  /* ================= EasyTier ================= */

  async function refreshEt() {
    try {
      etRunning = await call(window.api.et.running);
      if (etRunning) {
        const [p, n] = await Promise.all([call(window.api.et.peers), call(window.api.et.node)]);
        etPeers = p.peers || [];
        etNode = n;
      } else {
        etPeers = [];
        etNode = null;
      }
    } catch (e) { /* ignore */ }
    if (tab === 'easytier') render();
  }

  async function renderEasyTier() {
    const cfg = await call(window.api.et.config);

    const card = h('div', { class: 'card' },
      h('div', { class: 'card-title' },
        'EasyTier 虚拟局域网',
        h('span', { class: 'state-pill' },
          h('span', { class: etRunning ? 'state-dot on' : 'state-dot' }),
          etRunning ? '运行中' : '未启动'),
        h('span', { class: 'spacer' }),
        etRunning
          ? h('button', { class: 'btn btn-sm btn-danger', onclick: async () => {
            await call(window.api.et.stop); etRunning = false; toast('已停止', 'info'); render();
          } }, '停止')
          : h('button', { class: 'btn btn-sm btn-primary', onclick: startEt }, '启动'),
      ),
      h('div', { class: 'field-hint' },
        '适合你已经和朋友们约好网络名称/密码，或自建了节点的情况。启动后本机会获得一个虚拟 IP，其他组网成员可用「虚拟IP:端口」直连你的世界或服务器。TUN 模式通常需要管理员权限。'),
    );

    const nameInput = h('input', { type: 'text', value: cfg.networkName || '', placeholder: '例如 mc-friends-2026' });
    const secretInput = h('input', { type: 'text', value: cfg.networkSecret || '', placeholder: '可留空' });
    const peersInput = h('input', { type: 'text', value: cfg.peers || '', placeholder: 'tcp://public.easytier.top:11010（多个用空格分隔）' });
    const ipInput = h('input', { type: 'text', value: cfg.virtualIp || '', placeholder: '留空自动分配（DHCP）' });

    card.appendChild(h('div', { class: 'field-row' },
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '网络名称（所有人必须一致）'), nameInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, '网络密码'), secretInput),
    ));
    card.appendChild(h('div', { class: 'field' }, h('label', { class: 'field-label' }, '节点地址'), peersInput));
    card.appendChild(h('div', { class: 'field' }, h('label', { class: 'field-label' }, '指定虚拟 IP（可选）'), ipInput));

    card.appendChild(h('div', { class: 'row-wrap' },
      h('button', {
        class: 'btn',
        onclick: async () => {
          await call(window.api.et.setConfig, {
            networkName: nameInput.value.trim(),
            networkSecret: secretInput.value.trim(),
            peers: peersInput.value.trim(),
            virtualIp: ipInput.value.trim(),
          });
          toast('配置已保存', 'success');
        },
      }, '保存配置'),
      h('button', { class: 'btn btn-ghost', onclick: refreshEt }, '刷新状态'),
    ));

    root.appendChild(card);

    if (etNode && etNode.virtualIp) {
      root.appendChild(h('div', { class: 'card' },
        h('div', { class: 'card-title' }, '本机虚拟 IP',
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn btn-sm', onclick: () => copy(etNode.virtualIp, '虚拟 IP 已复制') }, '复制'),
        ),
        h('div', { class: 'room-code' }, etNode.virtualIp),
        h('div', { class: 'field-hint', style: { marginTop: '8px' } },
          '把这个 IP 发给同网络的朋友，他们用「IP:端口」即可连接你开放的世界。'),
      ));
    }

    const peerCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '网络成员', h('span', { class: 'card-sub' }, `${etPeers.length} 个节点`)),
    );
    if (!etPeers.length) {
      peerCard.appendChild(h('div', { class: 'field-hint' }, etRunning ? '暂时没有其他节点' : '启动后在此显示其他成员'));
    } else {
      const list = h('div', { class: 'list' });
      etPeers.forEach((p) => {
        list.appendChild(h('div', { class: 'list-item' },
          h('div', { class: 'item-main' },
            h('div', { class: 'item-title mono' }, p.ipv4, h('span', { class: 'tag' }, p.hostname || '-')),
            h('div', { class: 'item-desc' },
              `延迟 ${p.latency || '-'} ms · 丢包 ${p.loss || '-'} · ${p.proto || '-'} · NAT ${p.natType || '-'}`),
          ),
          h('div', { class: 'item-meta' },
            h('button', { class: 'btn btn-sm btn-ghost', onclick: () => copy(p.ipv4, '已复制 IP') }, '复制 IP'),
          ),
        ));
      });
      peerCard.appendChild(list);
    }
    root.appendChild(peerCard);

    if (etLog.length) {
      const logCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, 'EasyTier 日志'));
      const logEl = h('div', { class: 'log-panel', style: { height: '160px' } });
      etLog.slice(-100).forEach((l) => logEl.appendChild(h('div', { class: 'log-line log-stdout' }, l)));
      logEl.scrollTop = logEl.scrollHeight;
      logCard.appendChild(logEl);
      root.appendChild(logCard);
    }
  }

  async function startEt() {
    const cfg = await call(window.api.et.config);
    try {
      window.Core.setStatus('正在启动 EasyTier…', true);
      await call(window.api.et.start, cfg);
      etRunning = true;
      toast('EasyTier 已启动', 'success');
      setTimeout(refreshEt, 2500);
    } catch (e) {
      toast(`启动失败：${e.message}`, 'error', 7000);
    } finally {
      window.Core.setProgress(null);
      window.Core.setStatus('就绪');
      render();
    }
  }

  function onEtEvent(ev) {
    if (ev.type === 'log') {
      etLog.push(ev.text.replace(/\n$/, ''));
      if (etLog.length > 400) etLog.splice(0, 200);
    } else if (ev.type === 'exit') {
      etRunning = false;
      if (tab === 'easytier') render();
    } else if (ev.type === 'error') {
      toast(ev.text, 'error');
    }
  }

  /* ================= 服务器 ================= */

  async function loadServers() {
    try {
      serverList = await call(window.api.servers.list);
      render();
      pingAll();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function pingAll() {
    await Promise.all(serverList.map(async (s) => {
      try {
        serverPings[s.id] = await call(window.api.servers.ping, s.address);
      } catch (e) {
        serverPings[s.id] = { online: false, error: e.message };
      }
    }));
    if (tab === 'servers') render();
  }

  function sortedServers() {
    return serverList.slice().sort((a, b) => {
      const pa = serverPings[a.id];
      const pb = serverPings[b.id];
      const oa = pa && pa.online ? 1 : 0;
      const ob = pb && pb.online ? 1 : 0;
      if (oa !== ob) return ob - oa;
      const la = pa && pa.latency !== null && pa.latency !== undefined ? pa.latency : 99999;
      const lb = pb && pb.latency !== null && pb.latency !== undefined ? pb.latency : 99999;
      return la - lb;
    });
  }

  function renderServers() {
    const addCard = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '添加服务器'),
      h('div', { class: 'field-row' },
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '名称'),
          h('input', { type: 'text', id: 'srv-name', placeholder: '例如 我的服务器' })),
        h('div', { class: 'field' }, h('label', { class: 'field-label' }, '地址'),
          h('input', { type: 'text', id: 'srv-addr', placeholder: '例如 play.example.com 或 1.2.3.4:25565' })),
      ),
      h('div', { class: 'row' },
        h('button', {
          class: 'btn btn-primary',
          onclick: async () => {
            const name = document.getElementById('srv-name').value.trim();
            const addr = document.getElementById('srv-addr').value.trim();
            if (!addr) return toast('请输入服务器地址', 'warn');
            try {
              await call(window.api.servers.add, { name, address: addr });
              toast('已添加', 'success');
              loadServers();
            } catch (e) { toast(e.message, 'error'); }
          },
        }, '添加'),
        h('button', { class: 'btn btn-ghost', onclick: pingAll }, '刷新延迟'),
      ),
    );
    root.appendChild(addCard);

    if (!serverList.length) {
      root.appendChild(emptyState({
        icon: '🖥',
        title: '还没有服务器',
        desc: '添加后可直接从启动器进入，并显示延迟与在线人数',
      }));
      return;
    }

    const list = h('div', { class: 'list' });
    sortedServers().forEach((s) => {
      const p = serverPings[s.id];
      list.appendChild(h('div', { class: 'list-item' },
        h('div', {
          class: 'item-icon',
          style: p && p.icon ? { backgroundImage: `url(${p.icon})`, imageRendering: 'pixelated' } : {},
        }, p && p.icon ? '' : '🖥'),
        h('div', { class: 'item-main' },
          h('div', { class: 'item-title' },
            s.name,
            p ? h('span', { class: `tag ${p.online ? 'tag-green' : 'tag-red'}` },
              p.online ? `在线 · ${p.latency !== null && p.latency !== undefined ? p.latency + ' ms' : '延迟未知'}` : '离线')
              : h('span', { class: 'tag' }, '检测中…'),
            p && p.version ? h('span', { class: 'tag' }, p.version.name) : null,
          ),
          h('div', { class: 'item-desc' },
            `${s.address}${p && p.online ? ` · ${p.players ? `${p.players.online}/${p.players.max} 人` : ''} · ${p.motdText || ''}` : p && p.error ? ` · ${p.error}` : ''}`),
        ),
        h('div', { class: 'item-meta' },
          h('button', {
            class: 'btn btn-sm btn-primary',
            onclick: async () => {
              const inst = state.selectedInstance;
              if (!inst) return toast('请先选择实例', 'warn');
              if (!state.selectedAccount) return toast('请先选择账号', 'warn');
              try {
                const res = await call(window.api.instances.launch, { id: inst.id, server: s.address });
                window.Core.trackTask(res.taskId, '启动');
                state.gameRunning = true;
                toast(`正在启动并连接 ${s.name}`, 'success');
              } catch (e) { toast(`启动失败：${e.message}`, 'error', 6000); }
            },
          }, '进入'),
          h('button', {
            class: 'btn btn-sm btn-danger',
            onclick: async () => {
              await call(window.api.servers.remove, s.id);
              toast('已删除', 'success');
              loadServers();
            },
          }, '删除'),
        ),
      ));
    });
    root.appendChild(list);
  }

  window.Pages.multiplayer = {
    render,
    onTcEvent,
    onEtEvent,
    async onShow() {
      try {
        tcState = await call(window.api.tc.status);
      } catch (e) { tcState = { running: false }; }
      if (tab === 'servers') await loadServers();
      else if (tab === 'easytier') await refreshEt();
      else render();
    },
  };
})();
