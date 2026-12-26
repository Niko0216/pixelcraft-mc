/* 独立任务窗口 */
(function () {
  'use strict';
  const { $, h, clear, call, toast } = window.Core;

  const body = $('#tw-body');
  const summaryEl = $('#tw-summary');
  const countEl = $('#tw-count');

  function paintSummary(list) {
    const s = window.TaskView.summary();
    const active = list.filter((t) => t.status === 'running').length;
    countEl.textContent = list.length ? `${active} 个进行中 / 共 ${list.length} 个` : '';
    summaryEl.hidden = list.length === 0;
    if (list.length === 0) return;
    $('#tw-speed').textContent = s.speed > 0 ? `${window.Core.formatBytes(s.speed)}/s` : '-';
    $('#tw-bytes').textContent = s.bytesTotal > 0
      ? `${window.Core.formatBytes(s.bytesDone)} / ${window.Core.formatBytes(s.bytesTotal)}`
      : '-';
    $('#tw-files').textContent = String(s.doneFiles);
    $('#tw-running').textContent = String(s.running);
  }

  async function init() {
    $('#btn-min').onclick = () => window.api.win.minimize();
    $('#btn-max').onclick = () => window.api.win.maximize();
    $('#btn-close').onclick = () => window.api.win.close();

    $('#tw-clear').onclick = async () => {
      try { await call(window.api.tasks.clear); } catch (e) { toast(e.message, 'error'); }
    };

    // 主窗口关闭时任务窗口一起关掉（父窗口消失后自己也没意义）
    window.TaskView.register(body, {
      maxActive: 12,
      maxDone: 20,
      onRender: paintSummary,
    });
    window.TaskView.subscribe();
  }

  window.addEventListener('DOMContentLoaded', () => {
    init().catch((e) => {
      console.error(e);
      clear(body);
      body.appendChild(h('div', { class: 'task-empty' }, `初始化失败：${e.message}`));
    });
  });
})();
