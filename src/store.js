'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DAY = 24 * 60 * 60 * 1000;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];
// 提前提醒上限：两年（前端用「数量 + 单位」自由填写，单位最小到分钟、最大到年）
const MAX_REMIND_MIN = 60 * 24 * 366 * 2;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function randomId() {
  return crypto.randomUUID();
}

// 面板始终置顶、不再有“收起为边缘标签”，所以设置里只剩这些可选项
function defaultSettings() {
  return {
    snapToEdge: true,
    autoHide: true,
    sound: true,
    autoLaunch: false,
    expandedBounds: null
  };
}

function defaultData() {
  return { version: 1, reminders: [], settings: defaultSettings() };
}

function normalizeBounds(value) {
  if (!value || typeof value !== 'object') return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every((item) => Number.isFinite(Number(item)))) return null;
  return {
    x: Math.round(Number(x)),
    y: Math.round(Number(y)),
    width: Math.round(Number(width)),
    height: Math.round(Number(height))
  };
}

function normalizeReminder(input) {
  if (!input || typeof input !== 'object') return null;
  const dueAt = Number(input.dueAt);
  if (!Number.isFinite(dueAt)) return null;

  const notifiedFor = Number(input.notifiedFor);
  const doneAt = Number(input.doneAt);
  const createdAt = Number(input.createdAt);
  const id = typeof input.id === 'string' && input.id ? input.id.slice(0, 64) : randomId();

  return {
    id,
    // 重复计划的历次执行共用一个 seriesId，完成记录靠它找回系列里进行中的那条
    seriesId: typeof input.seriesId === 'string' && input.seriesId ? input.seriesId.slice(0, 64) : id,
    title: String(input.title || '').trim().slice(0, 80) || '未命名计划',
    note: String(input.note || '').slice(0, 500),
    dueAt: Math.round(dueAt),
    // 提前量：任意分钟数（1 分钟 ~ 两年），前端按「数量 + 单位」换算
    remindBeforeMin: Math.round(clamp(Number(input.remindBeforeMin) || 0, 0, MAX_REMIND_MIN)),
    repeat: REPEATS.includes(input.repeat) ? input.repeat : 'none',
    done: Boolean(input.done),
    doneAt: Number.isFinite(doneAt) && doneAt > 0 ? Math.round(doneAt) : null,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? Math.round(createdAt) : Date.now(),
    notifiedFor: Number.isFinite(notifiedFor) && notifiedFor > 0 ? Math.round(notifiedFor) : null,
    // 到执行时间仍未完成的那一次提醒是否已经发过（每条计划的每次执行只提醒一次）
    overdueAlerted: Boolean(input.overdueAlerted)
  };
}

function normalizeSettings(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const base = defaultSettings();
  const out = {
    snapToEdge: 'snapToEdge' in source ? Boolean(source.snapToEdge) : base.snapToEdge,
    autoHide: 'autoHide' in source ? Boolean(source.autoHide) : base.autoHide,
    sound: 'sound' in source ? Boolean(source.sound) : base.sound,
    autoLaunch: 'autoLaunch' in source ? Boolean(source.autoLaunch) : base.autoLaunch,
    expandedBounds: 'expandedBounds' in source ? normalizeBounds(source.expandedBounds) : base.expandedBounds
  };
  return out;
}

function normalizeData(input) {
  const source = input && typeof input === 'object' ? input : {};
  const reminders = Array.isArray(source.reminders)
    ? source.reminders.map(normalizeReminder).filter(Boolean)
    : [];
  return {
    version: 1,
    reminders,
    settings: normalizeSettings(source.settings || {})
  };
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = defaultData();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      this.data = normalizeData(JSON.parse(raw));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn('[store] 读取数据失败，使用默认数据：', error.message);
      }
      this.data = defaultData();
    }
    return this.data;
  }

  save() {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get reminders() {
    return this.data.reminders;
  }

  set reminders(list) {
    this.data.reminders = (Array.isArray(list) ? list : []).map(normalizeReminder).filter(Boolean);
  }

  get settings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = normalizeSettings({ ...this.data.settings, ...(patch || {}) });
    return this.data.settings;
  }
}

module.exports = {
  Store,
  DAY,
  MAX_REMIND_MIN,
  REPEATS,
  clamp,
  defaultData,
  defaultSettings,
  normalizeBounds,
  normalizeData,
  normalizeReminder,
  normalizeSettings,
  randomId
};
