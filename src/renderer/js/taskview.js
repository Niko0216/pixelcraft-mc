/* 任务视图：主窗口的任务面板与独立任务窗口共用的渲染逻辑 */
(function () {
  'use strict';
  const { h, clear } = window.Core;

  const STATUS_TEXT = { running: '进行中', done: '完成', error: '失败', cancelled: '已取消' };

  /** 按任务保存的日志，按任务分组，最多保留 300 行 */
  const taskLogs = new Map();
  const expandedLogs = new Set();
  /** 每个任务的文件明细（由 task:files 推送，任务列表里也会带一份快照） */
  const taskFiles = new Map();

  let taskList = [];
  const views = new Set();

  function appendTaskLog(taskId, text) {
    if (!taskId || !text) return;
    let lines = taskLogs.get(taskId);
    if (!lines) {
      lines = [];
      taskLogs.set(taskId, lines);
    }
    for (const line of String(text).split(/\r?\n/)) {
      if (line.trim()) lines.push(line);
    }
    if (lines.length > 300) lines.splice(0, lines.length - 300);
  }

  function setTaskFiles(taskId, data) {
    if (!taskId || !data) return;
    taskFiles.set(taskId, {
      activeFiles: data.activeFiles || [],
      recentFiles: data.recentFiles || [],
    });
  }

  /** 文件名缩短显示：保留头尾，中间省略 */
  function shortName(name, max = 46) {
    const s = String(name || '');
    if (s.length <= max) return s;
    const keep = Math.floor((max - 3) / 2);
    return `${s.slice(0, keep)}…${s.slice(-keep)}`;
  }

  function formatSpeed(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0) return '';
    return `${window.Core.formatBytes(bytesPerSec)}/s`;
  }

  /** 剩余时间估算 */
  function formatEta(task) {
    if (task.status !== 'running') return '';
    if (!task.speed || !task.bytesTotal || task.bytesDone >= task.bytesTotal) return '';
    const left = (task.bytesTotal - task.bytesDone) / task.speed;
    if (!Number.isFinite(left) || left < 1) return '';
    return `剩余 ${window.Core.formatDuration(left * 1000)}`;
  }

  function renderTask(task, opts) {
    const fmt = window.Core.formatBytes;
    const files = taskFiles.get(task.id) || { activeFiles: [], recentFiles: [] };
    const activeFiles = files.activeFiles.length ? files.activeFiles : (task.activeFiles || []);
    const recentFiles = files.recentFiles.length ? files.recentFiles : (task.recentFiles || []);

    const useBytes = task.bytesTotal > 0;
    const pct = useBytes
      ? Math.min(100, (task.bytesDone / task.bytesTotal) * 100)
      : (task.total ? Math.min(100, (task.done / task.total) * 100) : (task.status === 'done' ? 100 : 0));
    const sizeText = useBytes
      ? `${fmt(task.bytesDone)} / ${fmt(task.bytesTotal)}`
      : (task.total ? `${task.done} / ${task.total}` : '');
    const speedText = task.status === 'running' ? formatSpeed(task.speed) : '';
    const etaText = formatEta(task);

    const logs = taskLogs.get(task.id) || [];
    const expanded = expandedLogs.has(task.id);
    const shown = expanded ? logs.slice(-60) : logs.slice(-2);

    const meta = [];
    if (sizeText) meta.push(sizeText);
    if (speedText) meta.push(speedText);
    if (etaText) meta.push(etaText);
    if (task.total && task.status === 'running') meta.push(`${task.done}/${task.total} 个文件`);

    return h('div', { class: `task-item ${task.status}` },
      h('div', { class: 'task-item-top' },
        h('span', { class: 'task-item-title' }, task.title),
        h('span', { class: 'spacer' }),
        h('span', { class: 'task-status' }, STATUS_TEXT[task.status] || task.status),
        task.status === 'running' && task.cancelable
          ? h('button', {
            class: 'btn btn-sm btn-danger',
            onclick: async () => {
              await window.api.tasks.cancel(task.id);
            },
          }, '取消')
          : null,
      ),
      h('div', { class: 'task-item-text' }, task.error ? `错误：${task.error}` : (task.text || '')),
      h('div', { class: 'task-item-bar' }, h('div', { class: 'task-item-fill', style: { width: `${pct}%` } })),
      meta.length
        ? h('div', { class: 'task-item-meta' },
          meta.map((m, i) => h('span', { class: i === 1 && speedText ? 'task-speed' : '' }, m)))
        : null,
      activeFiles.length
        ? h('div', { class: 'task-files' },
          h('div', { class: 'task-files-head' }, `正在下载 ${activeFiles.length} 个`),
          activeFiles.slice(0, opts.maxActive || 6).map((f) => {
            const fp = f.size > 0 ? Math.min(100, (f.bytes / f.size) * 100) : 0;
            return h('div', { class: 'task-file' },
              h('span', { class: 'task-file-name', title: f.name }, shortName(f.name)),
              h('span', { class: 'task-file-size' }, f.size > 0 ? `${fmt(f.bytes)} / ${fmt(f.size)}` : fmt(f.bytes)),
              h('div', { class: 'task-file-bar' }, h('div', { class: 'task-file-fill', style: { width: `${fp}%` } })),
            );
          }),
          activeFiles.length > (opts.maxActive || 6)
            ? h('div', { class: 'task-files-more' }, `还有 ${activeFiles.length - (opts.maxActive || 6)} 个…`)
            : null,
        )
        : null,
      recentFiles.length
        ? h('div', { class: 'task-files' },
          h('div', { class: 'task-files-head' }, `已完成 ${recentFiles.length} 个`),
          h('div', { class: 'task-done-list' },
            recentFiles.slice(-(opts.maxDone || 8)).reverse().map((f) => h('div', { class: 'task-done' },
              h('span', { class: 'task-done-mark' }, window.Icons.el('check', 11)),
              h('span', { class: 'task-file-name', title: f.name }, shortName(f.name)),
              h('span', { class: 'task-file-size' }, f.size ? fmt(f.size) : ''),
            )),
          ),
        )
        : null,
      logs.length
        ? h('div', { class: 'task-item-log' },
          h('div', {
            class: 'task-log-toggle',
            onclick: () => {
              if (expandedLogs.has(task.id)) expandedLogs.delete(task.id);
              else expandedLogs.add(task.id);
              renderAll();
            },
          }, expanded ? `收起日志（${logs.length} 行）` : `展开日志（${logs.length} 行）`),
          shown.length ? h('pre', { class: 'task-log-body' }, shown.join('\n')) : null,
        )
        : null,
    );
  }

  function renderView(view) {
    const listEl = view.listEl;
    if (!listEl) return;
    clear(listEl);
    if (!taskList.length) {
      listEl.appendChild(h('div', { class: 'task-empty' }, '暂时没有任务'));
      return;
    }
    taskList.forEach((t) => listEl.appendChild(renderTask(t, view.opts || {})));
    if (view.opts && view.opts.onRender) view.opts.onRender(taskList);
  }

  function renderAll() {
    views.forEach(renderView);
  }

  /** 注册一个任务视图。opts: { maxActive, maxDone, onRender } */
  function register(listEl, opts = {}) {
    const view = { listEl, opts };
    views.add(view);
    renderView(view);
    return () => views.delete(view);
  }

  function setTasks(list) {
    taskList = list || [];
    const alive = new Set(taskList.map((t) => t.id));
    for (const id of [...taskLogs.keys()]) {
      if (!alive.has(id)) {
        taskLogs.delete(id);
        expandedLogs.delete(id);
      }
    }
    for (const id of [...taskFiles.keys()]) {
      if (!alive.has(id)) taskFiles.delete(id);
    }
    renderAll();
  }

  function getTasks() {
    return taskList;
  }

  /** 汇总所有进行中任务的速度、字节与文件数 */
  function summary() {
    let speed = 0;
    let bytesDone = 0;
    let bytesTotal = 0;
    let running = 0;
    let doneFiles = 0;
    for (const t of taskList) {
      if (t.status === 'running') {
        running++;
        speed += t.speed || 0;
      }
      bytesDone += t.bytesDone || 0;
      bytesTotal += t.bytesTotal || 0;
      const f = taskFiles.get(t.id);
      doneFiles += (f && f.recentFiles.length) || (t.recentFiles || []).length;
    }
    return { speed, bytesDone, bytesTotal, running, doneFiles };
  }

  /** 订阅主进程推送。重复调用会重复订阅，页面只调一次。 */
  function subscribe() {
    window.api.on.tasksChanged((list) => {
      // 任务列表快照里带文件明细，先灌进缓存再渲染
      (list || []).forEach((t) => {
        if (t.activeFiles || t.recentFiles) setTaskFiles(t.id, t);
      });
      setTasks(list);
    });
    window.api.on.taskFiles((p) => {
      if (!p || !p.taskId) return;
      setTaskFiles(p.taskId, p);
      renderAll();
    });
    window.api.on.taskLog((p) => {
      if (!p || !p.taskId) return;
      appendTaskLog(p.taskId, p.text);
      renderAll();
    });
    window.api.tasks.list().then((res) => {
      if (res && res.ok) {
        (res.data || []).forEach((t) => setTaskFiles(t.id, t));
        setTasks(res.data || []);
      }
    }).catch(() => {});
  }

  window.TaskView = {
    register, subscribe, setTasks, getTasks, summary, renderAll,
  };
})();
