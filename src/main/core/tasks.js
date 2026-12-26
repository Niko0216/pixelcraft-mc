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
    /** 瞬时下载速度（字节/秒），由 update 按时间窗口推算 */
    speed: 0,
    /** 速度采样点：[时间戳, 累计字节]，只保留最近几秒 */
    samples: [],
    /** 正在下载的文件：[{ name, bytes, size }] */
    activeFiles: [],
    /** 最近完成的文件：[{ name, size, at, ok }]，最多保留 200 条 */
    recentFiles: [],
  };
  tasks.set(id, task);
  notify();
  return { id, signal: controller.signal };
}

/** 按最近 3 秒的采样推算下载速度，避免数值抖动 */
const SPEED_WINDOW = 3000;

function pushSpeedSample(t) {
  const now = Date.now();
  t.samples.push([now, t.bytesDone]);
  while (t.samples.length > 2 && now - t.samples[0][0] > SPEED_WINDOW) t.samples.shift();
  if (t.samples.length < 2) return;
  const [t0, b0] = t.samples[0];
  const [t1, b1] = t.samples[t.samples.length - 1];
  const dt = (t1 - t0) / 1000;
  // 字节数回退（换了阶段重新计数）时清空采样，避免算出负速度
  if (b1 < b0) {
    t.samples = [[t1, b1]];
    t.speed = 0;
    return;
  }
  t.speed = dt > 0.25 ? Math.round((b1 - b0) / dt) : t.speed;
}

/** 记录一个文件开始下载 */
function fileStart(id, file) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running' || !file || !file.name) return;
  t.activeFiles = t.activeFiles.filter((f) => f.name !== file.name);
  t.activeFiles.push({ name: file.name, bytes: 0, size: file.size || 0 });
  if (t.activeFiles.length > 40) t.activeFiles.shift();
}

/** 更新某个正在下载文件的字节进度 */
function fileProgress(id, name, bytes, size) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running') return;
  const f = t.activeFiles.find((x) => x.name === name);
  if (!f) return;
  if (bytes !== undefined) f.bytes = bytes;
  if (size) f.size = size;
}

/** 记录一个文件结束（成功或失败），移出活跃列表并追加到最近完成 */
function fileEnd(id, name, info = {}) {
  const t = tasks.get(id);
  if (!t || !name) return;
  const idx = t.activeFiles.findIndex((f) => f.name === name);
  const prev = idx >= 0 ? t.activeFiles[idx] : null;
  if (idx >= 0) t.activeFiles.splice(idx, 1);
  if (info.ok === false) return; // 失败的文件不进"已完成"列表
  t.recentFiles.push({
    name,
    size: info.size || (prev && prev.size) || 0,
    at: Date.now(),
    ok: true,
  });
  if (t.recentFiles.length > 200) t.recentFiles.splice(0, t.recentFiles.length - 200);
}

function update(id, patch = {}) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running') return;
  if (patch.done !== undefined) t.done = patch.done;
  if (patch.total !== undefined) t.total = patch.total;
  if (patch.bytesDone !== undefined) {
    const prev = t.bytesDone;
    t.bytesDone = patch.bytesDone;
    // 阶段切换导致字节数归零时重置采样
    if (patch.bytesDone < prev) t.samples = [];
    if (patch.bytesDone > prev) pushSpeedSample(t);
  }
  if (patch.bytesTotal !== undefined) t.bytesTotal = patch.bytesTotal;
  if (patch.text) t.text = patch.text;
  if (patch.stage !== undefined) t.stage = patch.stage;
  notify();
}

function finish(id, status = 'done', error = null) {
  const t = tasks.get(id);
  if (!t) return;
  t.status = status;
  t.error = error ? String(error.message || error) : null;
  t.finishedAt = Date.now();
  t.speed = 0;
  t.activeFiles = [];
  notify();
  // 保留一段时间供界面展示结果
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
  t.speed = 0;
  t.activeFiles = [];
  notify();
  setTimeout(() => {
    tasks.delete(id);
    notify();
  }, 3000);
  return true;
}

/** 读取单个任务的内部记录（主进程用，不对外暴露） */
function get(id) {
  return tasks.get(id) || null;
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
    stage: t.stage || null,
    speed: t.speed || 0,
    activeFiles: t.activeFiles.map((f) => ({ ...f })),
    recentFiles: t.recentFiles.slice(-200).map((f) => ({ ...f })),
  }));
}

function clearFinished() {
  for (const [id, t] of tasks) {
    if (t.status !== 'running') tasks.delete(id);
  }
  notify();
}

module.exports = {
  create, update, finish, cancel, list, get, clearFinished, onChange,
  fileStart, fileProgress, fileEnd,
};
