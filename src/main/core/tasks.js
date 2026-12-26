'use strict';
/**
 * 任务中心：统一登记主进程里的长耗时任务（下载、安装、启动），
 * 支持查询进度与取消（通过 AbortController）。
 */
const tasks = new Map();
let listener = null;

function onChange(fn) {
  listener = fn;
}

function notify() {
  if (listener) {
    try { listener(list()); } catch (e) { /* ignore */ }
  }
}

/** 创建任务，返回 { id, signal } */
function create(id, title, opts = {}) {
  const controller = new AbortController();
  const task = {
    id,
    title,
    kind: opts.kind || 'download',
    cancelable: opts.cancelable !== false,
    status: 'running',
    done: 0,
    total: 0,
    bytesDone: 0,
    bytesTotal: 0,
    text: title,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    controller,
  };
  tasks.set(id, task);
  notify();
  return { id, signal: controller.signal };
}

function update(id, patch = {}) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running') return;
  if (patch.done !== undefined) t.done = patch.done;
  if (patch.total !== undefined) t.total = patch.total;
  if (patch.bytesDone !== undefined) t.bytesDone = patch.bytesDone;
  if (patch.bytesTotal !== undefined) t.bytesTotal = patch.bytesTotal;
  if (patch.text) t.text = patch.text;
  notify();
}

function finish(id, status = 'done', error = null) {
  const t = tasks.get(id);
  if (!t) return;
  t.status = status;
  t.error = error ? String(error.message || error) : null;
  t.finishedAt = Date.now();
  notify();
  // 保留一小段时间供界面展示结果
  setTimeout(() => {
    const cur = tasks.get(id);
    if (cur && cur.status !== 'running') {
      tasks.delete(id);
      notify();
    }
  }, 6000);
}

function cancel(id) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running' || !t.cancelable) return false;
  try { t.controller.abort(); } catch (e) { /* ignore */ }
  t.status = 'cancelled';
  t.text = '已取消';
  t.finishedAt = Date.now();
  notify();
  setTimeout(() => {
    tasks.delete(id);
    notify();
  }, 3000);
  return true;
}

function list() {
  return [...tasks.values()].map((t) => ({
    id: t.id,
    title: t.title,
    kind: t.kind,
    cancelable: t.cancelable,
    status: t.status,
    done: t.done,
    total: t.total,
    bytesDone: t.bytesDone,
    bytesTotal: t.bytesTotal,
    text: t.text,
    error: t.error,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt,
  }));
}

function clearFinished() {
  for (const [id, t] of tasks) {
    if (t.status !== 'running') tasks.delete(id);
  }
  notify();
}

module.exports = { create, update, finish, cancel, list, clearFinished, onChange };
