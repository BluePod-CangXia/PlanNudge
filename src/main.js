'use strict';

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  screen,
  shell,
  powerMonitor
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Store, DAY, clamp } = require('./store');
const i18n = require('./i18n');

const t = (key, params) => i18n.t(key, params);

const IS_SMOKE = process.env.PLANNUDGE_SMOKE === '1';
const APP_ID = 'com.plannudge.app';
const PANEL = { width: 348, height: 568 };
// 状态栏上方的小提醒卡（面板关闭时到点弹出）：只放标题、执行时间、倒计时
const TOAST = { width: 340, height: 164, gap: 8 };
const SNAP_DISTANCE = 32;
// setTimeout 能接受的最大延时是 2^31-1 毫秒（约 24.8 天）：超过会被 Node 悄悄截成 1ms 立刻执行，
// 于是“一年后才到点”的计划会刚排完就触发、触发完又排一次 → 无限弹提醒。
// 所以长等待要拆成多段，每段到点只重新排期（见 armNotification）。
const MAX_TIMER_DELAY = 2147483647;

let win = null;
let tray = null;
let toastWin = null;
let legalWin = null;
let toastReady = false;
let toastPending = null;
let store = null;
let edge = 'right';
let quitting = false;
let notifyTimers = [];
let moveTimer = null;
let trayTimer = null;
let moving = false;
// 窗口滑动动画令牌：收起 / 隐藏 / 到点弹出等状态切换会取消上一条动画，
// 否则动画剩余的帧会把窗口又拽回缩进位置，导致“缩进后弹不回来”。
let windowAnimSeq = 0;
let windowAnimCancel = null;

// 贴边自动缩进：只有用户把面板拖到屏幕左 / 右 / 上边缘并松手时才缩进，
// 只留一条窄边（宽度与 styles.css 中 .inset-handle 保持一致）。
// hoverGrace / leaveDelay 只服务于“从窄条展开、但没有拖动面板”的那次展开：鼠标移开要自己缩回去
const INSET = {
  reveal: 18,
  restoreDelay: 150,
  cooldown: 350,
  poll: 160,
  hitPadding: 7,
  hoverGrace: 420,
  leaveDelay: 280
};
let insetting = false;
let insetEdge = 'right';
let insetAt = 0;
let preInsetBounds = null;
let restoreTimer = null;
let pointerTimer = null;
let modalOpen = false;
// 从窄条悬停展开、期间用户还没拖动过面板：鼠标一离开就自动缩回
let hoverRevealed = false;
let hoverRevealedAt = 0;
let leaveInsetTimer = null;
// 到点提醒：状态栏（托盘）图标闪烁 + 缩进条闪烁 + 面板内提醒框
let alertState = null;
let alertInsetReturn = false;
let trayBlinkTimer = null;
let trayBlinkStopTimer = null;
let trayBlinkLit = false;
let trayNormalImage = null;
// 闪烁“灭”的那一帧：尺寸和常态一样、整图透明，切过去那一格就空掉，看起来是整颗图标在闪
let trayBlinkOffImage = null;
// 主进程自己挪窗口（启动 / 重置 / 吸附 / 滑入滑出）时先打标记，
// 免得把程序化的位置变更当成“用户把面板拖到了屏边”，一放下就缩进
let selfMoveUntil = 0;

app.setName('PlanNudge');
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}
if (IS_SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'plannudge-smoke-')));
}

const pad = (value) => String(value).padStart(2, '0');

function repeatLabel(repeat) {
  if (repeat === 'daily') return t('repeat.daily');
  if (repeat === 'weekly') return t('repeat.weekly');
  if (repeat === 'monthly') return t('repeat.monthly');
  if (repeat === 'yearly') return t('repeat.yearly');
  return '';
}

// 距执行天数：按「日历日」相减，和面板 / 提醒卡上的数字保持一致
function calendarDayGap(ts, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const target = new Date(ts);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - start.getTime()) / DAY);
}

function relativeText(dueAt) {
  const diff = dueAt - Date.now();
  if (diff < 0) return t('relative.due');
  if (diff < 3600000) return t('relative.minutes', { n: Math.max(1, Math.round(diff / 60000)) });
  if (diff < DAY) {
    const total = Math.floor(diff / 1000);
    const clock = `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
    return t('relative.countdown', { c: clock });
  }
  return t('relative.days', { n: calendarDayGap(dueAt) });
}

function truncate(text, length) {
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function assetPath(file) {
  const base = app.isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, '..', 'assets');
  return path.join(base, file);
}

// 法律文档：随包附带的 Markdown。打包后位于 resources\legal\（见 electron-builder.*.json
// 的 extraResources），开发态与冒烟测试直接读仓库里的同一份文件。
const LEGAL_DOCS = {
  privacy: { zh: 'docs/PRIVACY.zh-CN.md', en: 'docs/PRIVACY.md' },
  eula: { zh: 'docs/EULA.zh-CN.md', en: 'docs/EULA.md' },
  // 关于里的第三项：三份原文合成一页（原来分三个入口）。files 的顺序就是页内顺序，
  // 小节标题走 i18n；原文逐份保留在 resources/legal 下，合规要求照旧满足。
  licenses: {
    files: ['LICENSE', 'THIRD-PARTY-NOTICES.md', 'TRADEMARK.md'],
    sections: ['legal.licensesMit', 'legal.licensesThirdParty', 'legal.licensesTrademark']
  }
};

// 一个入口对应的原始文件列表（简单文档一份，licenses 三份）
function legalEntryFiles(entry) {
  if (typeof entry === 'string') return [entry];
  if (entry.files) return entry.files.slice();
  const relative = entry[i18n.getLocale()] || entry.en;
  return [relative];
}

function legalFile(relative) {
  // extraResources 把 docs/EULA.zh-CN.md 摊平到 legal 目录，只有文件名是稳定的
  return app.isPackaged
    ? path.join(process.resourcesPath, 'legal', path.basename(relative))
    : path.join(__dirname, '..', relative);
}

// 「在文件夹中显示」只认单份文档：licenses 落到 LICENSE 所在的 legal 目录
function legalDocPath(key) {
  const entry = LEGAL_DOCS[key];
  if (!entry) return null;
  return legalFile(legalEntryFiles(entry)[0]);
}

function readLegalDoc(key) {
  const entry = LEGAL_DOCS[key];
  if (!entry) return null;
  const title = t('legal.' + key);
  const files = legalEntryFiles(entry);
  const read = (relative) => fs.readFileSync(legalFile(relative), 'utf8').trim();
  if (files.length === 1) {
    return { key, title, file: path.basename(files[0]), text: read(files[0]) };
  }
  const parts = ['> ' + t('legal.licensesIntro'), ''];
  files.forEach((relative, index) => {
    parts.push('## ' + t(entry.sections[index]), '', read(relative), '', '---', '');
  });
  parts.pop();
  return {
    key,
    title,
    file: files.map((relative) => path.basename(relative)).join(' · '),
    text: parts.join('\n')
  };
}

// 法律窗口里的链接只允许打开官网与官方仓库（渲染层传来的 URL 一律当作不可信输入）
const LEGAL_LINK_RULES = [/^https:\/\/bluepod\.com\.cn\//i, /^https:\/\/github\.com\/BluePod-CangXia\/PlanNudge\//i];

function isAllowedLegalLink(url) {
  return LEGAL_LINK_RULES.some((rule) => rule.test(String(url || '')));
}

function dataFile() {
  return path.join(app.getPath('userData'), 'data', 'store.json');
}

// 旧版本（DeskPlan / 桌面计划提醒）的 userData 目录，用于首次启动时平滑迁移数据
const LEGACY_APP_NAMES = ['DeskPlan', '桌面计划提醒'];

function migrateLegacyData() {
  if (IS_SMOKE) return;
  try {
    const target = dataFile();
    if (fs.existsSync(target)) return;
    const appData = app.getPath('appData');
    for (const name of LEGACY_APP_NAMES) {
      const source = path.join(appData, name, 'data', 'store.json');
      if (!fs.existsSync(source)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      console.log(t('log.migrated'), source);
      return;
    }
  } catch (error) {
    console.warn(t('log.migrateFailed'), error.message);
  }
}

function displayFor(bounds) {
  return screen.getDisplayMatching(bounds);
}

function isOnScreen(bounds) {
  return screen.getAllDisplays().some(({ workArea }) => {
    return (
      bounds.x + 80 > workArea.x &&
      bounds.x < workArea.x + workArea.width - 80 &&
      bounds.y + 60 > workArea.y &&
      bounds.y < workArea.y + workArea.height - 60
    );
  });
}

function panelHeight(workArea) {
  return Math.max(360, Math.min(PANEL.height, workArea.height - 56));
}

// 面板常驻屏幕右侧：启动、重置位置都贴住右侧屏边，纵向沿用上次的位置
function rightDockedBounds(anchor) {
  const area = anchor ? displayFor(anchor).workArea : screen.getPrimaryDisplay().workArea;
  const width = PANEL.width;
  const height = panelHeight(area);
  const y = anchor
    ? clamp(anchor.y, area.y, area.y + area.height - height)
    : area.y + Math.max(8, (area.height - height) / 2);
  return {
    x: toInt(area.x + area.width - width, area.x),
    y: toInt(y, area.y),
    width,
    height
  };
}

function startupBounds() {
  const saved = store.settings.expandedBounds;
  return rightDockedBounds(saved && isOnScreen(saved) ? saved : null);
}

function edgeOf(bounds) {
  const { workArea } = displayFor(bounds);
  return bounds.x + bounds.width / 2 < workArea.x + workArea.width / 2 ? 'left' : 'right';
}

// 精确贴住左 / 右 / 上屏边（误差 1px 内）时返回缩进的方位。
// 左上 / 右上角会同时贴住两条边，这里优先左右：竖条比横条更好点，也是原来的行为。
function anchorEdgeOf(bounds) {
  const { workArea } = displayFor(bounds);
  if (Math.abs(bounds.x - workArea.x) <= 1) return 'left';
  if (Math.abs(workArea.x + workArea.width - (bounds.x + bounds.width)) <= 1) return 'right';
  if (Math.abs(bounds.y - workArea.y) <= 1) return 'top';
  return null;
}

// 没有明确方位时（到点提醒后缩回、端口变化等）取最近的一条屏边，含上边缘
function nearestEdgeOf(bounds) {
  const { workArea } = displayFor(bounds);
  const gaps = {
    left: Math.abs(bounds.x - workArea.x),
    right: Math.abs(workArea.x + workArea.width - (bounds.x + bounds.width)),
    top: Math.abs(bounds.y - workArea.y)
  };
  return Object.keys(gaps).reduce((best, key) => (gaps[key] < gaps[best] ? key : best), 'right');
}

// 缩进前先贴到目标屏边（左 / 右 / 上），保证窄条与窗口严丝合缝、鼠标移回时能被命中
function dockBounds(bounds, targetEdge) {
  const { workArea } = displayFor(bounds);
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  const x =
    targetEdge === 'left'
      ? workArea.x
      : targetEdge === 'right'
        ? workArea.x + workArea.width - width
        : clamp(bounds.x, workArea.x, workArea.x + workArea.width - width);
  const y =
    targetEdge === 'top' ? workArea.y : clamp(bounds.y, workArea.y, workArea.y + workArea.height - height);
  return { x: toInt(x, workArea.x), y: toInt(y, workArea.y), width: Math.round(width), height: Math.round(height) };
}

function snapBounds(bounds) {
  const { workArea } = displayFor(bounds);
  let { x, y } = bounds;
  // 吸附始终开启（设置里已不再提供开关）：贴到边缘附近就对齐，方便判断是否要缩进
  if (Math.abs(x - workArea.x) <= SNAP_DISTANCE) x = workArea.x;
  else if (Math.abs(workArea.x + workArea.width - (x + bounds.width)) <= SNAP_DISTANCE) {
    x = workArea.x + workArea.width - bounds.width;
  }
  if (Math.abs(y - workArea.y) <= SNAP_DISTANCE) y = workArea.y;
  else if (Math.abs(workArea.y + workArea.height - (y + bounds.height)) <= SNAP_DISTANCE) {
    y = workArea.y + workArea.height - bounds.height;
  }
  x = clamp(x, workArea.x, workArea.x + workArea.width - bounds.width);
  y = clamp(y, workArea.y, workArea.y + workArea.height - bounds.height);
  return { x: toInt(x, 0), y: toInt(y, 0), width: bounds.width, height: bounds.height };
}

function pointInRect(point, rect, margin = 0) {
  return (
    point.x >= rect.x - margin &&
    point.x <= rect.x + rect.width + margin &&
    point.y >= rect.y - margin &&
    point.y <= rect.y + rect.height + margin
  );
}

// 缩进后的窗口位置：左右只留 18px 竖条，上边缘只留 18px 横条
function insetBoundsOf(bounds, targetEdge) {
  const { workArea } = displayFor(bounds);
  const width = Math.max(1, bounds.width);
  const height = Math.max(1, bounds.height);
  const x =
    targetEdge === 'left'
      ? workArea.x - width + INSET.reveal
      : targetEdge === 'top'
        ? clamp(bounds.x, workArea.x, workArea.x + workArea.width - width)
        : workArea.x + workArea.width - INSET.reveal;
  const y = targetEdge === 'top' ? workArea.y - height + INSET.reveal : bounds.y;
  return {
    x: toInt(x, Math.round(workArea.x)),
    y: toInt(y, Math.round(workArea.y)),
    width: toInt(width, INSET.reveal),
    height: toInt(height, INSET.reveal)
  };
}

// 缩进后仍然露在屏幕里的那条窄边（用于判断鼠标是否移回）
function insetStripOf(bounds, targetEdge) {
  const { workArea } = displayFor(bounds);
  if (targetEdge === 'top') {
    return { x: bounds.x, y: workArea.y, width: bounds.width, height: INSET.reveal };
  }
  const x = targetEdge === 'left' ? workArea.x : workArea.x + workArea.width - INSET.reveal;
  return { x, y: bounds.y, width: INSET.reveal, height: bounds.height };
}

function notifyInset() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('window:inset', { inset: insetting, edge: insetEdge });
  }
}

function cancelInsetTimers() {
  if (restoreTimer) {
    clearTimeout(restoreTimer);
    restoreTimer = null;
  }
}

function clearLeaveInsetTimer() {
  if (leaveInsetTimer) {
    clearTimeout(leaveInsetTimer);
    leaveInsetTimer = null;
  }
}

// 结束“悬停展开”状态：之后鼠标移开也不再自动缩回（用户拖过面板 / 隐藏 / 到点弹出都算结束）
function cancelHoverReveal() {
  hoverRevealed = false;
  hoverRevealedAt = 0;
  clearLeaveInsetTimer();
}

function markHoverReveal() {
  hoverRevealed = true;
  hoverRevealedAt = Date.now();
  clearLeaveInsetTimer();
}

// 窗口是被我们自己挪动的：这些 moved 事件不能当成“用户拖到屏边”去触发缩进
function markSelfMove(duration = 420) {
  selfMoveUntil = Date.now() + duration;
}

function isSelfMove() {
  return Date.now() < selfMoveUntil;
}

// 坐标必须是整数：Electron 的 setPosition / setBounds 只接受 int32。
// 显示器热插拔、缩放、系统校时都会让插值算出小数、NaN 甚至上千亿这种值，
// 传进去会抛 “conversion failure”，从定时器里抛出就直接把主进程弹成 JS 错误框。
function toInt(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const rounded = Math.round(number);
  // Math.round(-0.4) 得到的是 -0：Electron 的 int32 转换不接受 -0，
  // 会抛 “conversion failure from ”，所以这里统一归成 +0。
  return rounded === 0 ? 0 : rounded;
}

// 动画计时必须用单调时钟：系统校时把 Date.now() 往回拨时，进度会变成很大的负数，
// 缓动曲线会把坐标推到 int32 之外（setPosition 抛错 → 主进程崩溃）。
const monotonicNow =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now();

// 滑动动画某一帧的整数坐标（纯函数，方便冒烟测试）：慢出缓动，进度夹在 0~1 之间。
function animationFrame(from, to, progress) {
  const startX = toInt(from && from.x, 0);
  const startY = toInt(from && from.y, 0);
  const endX = toInt(to && to.x, startX);
  const endY = toInt(to && to.y, startY);
  const ratio = Number.isFinite(progress) ? Math.min(Math.max(progress, 0), 1) : 1;
  const eased = 1 - Math.pow(1 - ratio, 3);
  return {
    x: toInt(startX + (endX - startX) * eased, endX),
    y: toInt(startY + (endY - startY) * eased, endY)
  };
}

function animateWindowTo(target, duration = 190) {
  cancelWindowAnimation();
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) {
      resolve();
      return;
    }
    const start = win.getBounds();
    const from = { x: toInt(start.x, 0), y: toInt(start.y, 0) };
    const to = { x: toInt(target && target.x, from.x), y: toInt(target && target.y, from.y) };
    if (from.x === to.x && from.y === to.y) {
      resolve();
      return;
    }
    const startedAt = monotonicNow();
    const token = ++windowAnimSeq;
    let timer = null;
    let settled = false;
    moving = true;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (windowAnimCancel === cancel) windowAnimCancel = null;
      moving = false;
      // 动画期间的 moved 事件都是我们自己造成的，落地后再宽限一会儿
      markSelfMove(360);
      resolve();
    };
    const cancel = () => finish();
    windowAnimCancel = cancel;
    const step = () => {
      if (settled) return;
      if (token !== windowAnimSeq || !win || win.isDestroyed()) {
        finish();
        return;
      }
      const progress = Math.min(1, (monotonicNow() - startedAt) / duration);
      markSelfMove(240);
      const point = animationFrame(from, to, progress);
      try {
        win.setPosition(point.x, point.y, false);
      } catch (error) {
        // 动画途中窗口被销毁 / 系统拒绝这次移动：直接落到终点，不要抛进定时器里
        console.warn(t('log.animationAborted'), error && error.message);
        // 落到终点：即使系统拒绝了某一帧，也不能把面板留在半路上
        try {
          win.setPosition(to.x, to.y, false);
        } catch (inner) {
          // 窗口已经不可用，放弃
        }
        finish();
        return;
      }
      if (progress < 1) timer = setTimeout(step, 15);
      else finish();
    };
    step();
  });
}

// 立即中止正在进行的滑入 / 滑出动画（窗口位置交给调用方决定）
function cancelWindowAnimation() {
  if (windowAnimCancel) {
    const cancel = windowAnimCancel;
    windowAnimCancel = null;
    cancel();
  }
  moving = false;
}

// 缩进前的窗口位置；显示器被拔掉等情况会被重新夹回可视区域
function insetRestoreTarget() {
  if (!preInsetBounds) return startupBounds();
  const { workArea } = displayFor(preInsetBounds);
  return {
    x: toInt(clamp(preInsetBounds.x, workArea.x, workArea.x + workArea.width - preInsetBounds.width), workArea.x),
    y: toInt(clamp(preInsetBounds.y, workArea.y, workArea.y + workArea.height - preInsetBounds.height), workArea.y),
    width: preInsetBounds.width,
    height: preInsetBounds.height
  };
}

// 展开位置要落盘，否则缩进 / 收起来回切换后窗口会跳回旧位置。
function persistExpandedBounds(bounds) {
  if (!bounds) return;
  const prev = store.settings.expandedBounds;
  if (
    prev &&
    prev.x === bounds.x &&
    prev.y === bounds.y &&
    prev.width === bounds.width &&
    prev.height === bounds.height
  ) {
    return;
  }
  store.updateSettings({ expandedBounds: { ...bounds } });
  store.save();
}

// 隐藏 / 收起 / 到点弹出前同步退出缩进：直接复位窗口并清空状态，不播动画
function leaveInsetSync() {
  cancelInsetTimers();
  cancelHoverReveal();
  if (!insetting || !win || win.isDestroyed()) return null;
  const target = insetRestoreTarget();
  insetting = false;
  preInsetBounds = null;
  edge = edgeOf(target);
  cancelWindowAnimation();
  markSelfMove();
  win.setPosition(target.x, target.y);
  notifyInset();
  persistExpandedBounds(target);
  return target;
}

async function setInset(next, options = {}) {
  const immediate = Boolean(options.immediate);
  const force = Boolean(options.force);
  next = Boolean(next);
  if (!win || win.isDestroyed()) return insetting;

  if (next) {
    if (insetting) return insetting;
    if (!force && (modalOpen || moving)) return insetting;
    if (!force && store.settings.autoHide === false) return false;
    if (!win.isVisible()) return false;
    cancelInsetTimers();
    cancelHoverReveal();
    // 缩进等于用户主动把面板收起来了：提醒框一起关掉，闪烁同时停止
    if (alertState) closeAlert({ reinset: false });
    // 不在屏边时先贴到最近的一条屏边（左 / 右 / 上），让“缩进”始终有明确的方向
    let bounds = win.getBounds();
    const targetEdge = anchorEdgeOf(bounds) || nearestEdgeOf(bounds);
    const docked = dockBounds(bounds, targetEdge);
    if (docked.x !== bounds.x || docked.y !== bounds.y) {
      cancelWindowAnimation();
      markSelfMove();
      win.setBounds(docked);
      bounds = docked;
    }
    preInsetBounds = bounds;
    insetEdge = targetEdge;
    edge = targetEdge;
    insetting = true;
    insetAt = Date.now();
    const target = insetBoundsOf(bounds, targetEdge);
    if (immediate) {
      cancelWindowAnimation();
      markSelfMove();
      win.setPosition(target.x, target.y);
    } else {
      // 先让面板跟着窗口滑出屏幕，动画结束再切换成边缘窄条，避免一瞬间“消失”。
      await animateWindowTo(target);
      if (!insetting) return insetting; // 动画途中被隐藏等操作打断
    }
    persistExpandedBounds(bounds);
    notifyInset();
    return insetting;
  }

  if (!insetting) {
    cancelInsetTimers();
    return false;
  }

  const target = insetRestoreTarget();
  insetting = false;
  preInsetBounds = null;
  // 恢复成完整面板后，界面上的方位回到左 / 右（窄条隐藏，只有下次缩进才需要方向）
  edge = edgeOf(target);
  notifyInset();
  if (immediate) {
    cancelWindowAnimation();
    markSelfMove();
    win.setPosition(target.x, target.y);
  } else {
    await animateWindowTo(target);
  }
  persistExpandedBounds(target);
  return false;
}

// 鼠标轮询做两件事：
// 1) 移回屏边窄条 → 把面板拉回来；
// 2) 从窄条展开、但期间没拖动过面板时，鼠标一离开面板就自动缩回去（拖到屏边仍然照旧缩进）。
function watchPointer(pointOverride) {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  if (moving) return; // 滑出 / 滑入动画未完时不响应，避免刚缩进去又被拽回来
  const point = pointOverride || screen.getCursorScreenPoint();

  if (!insetting) {
    if (!hoverRevealed) return;
    // 弹窗 / 提醒框打开时先别缩，免得把正在看的内容抽走
    if (modalOpen || alertState || Date.now() - hoverRevealedAt < INSET.hoverGrace) {
      clearLeaveInsetTimer();
      return;
    }
    if (pointInRect(point, win.getBounds(), 2)) {
      clearLeaveInsetTimer();
      return;
    }
    if (leaveInsetTimer) return;
    // 鼠标只是路过（比如快速掠过面板边缘）不算“移开”，稳定离开一小会儿才缩回
    leaveInsetTimer = setTimeout(() => {
      leaveInsetTimer = null;
      if (!hoverRevealed || insetting || modalOpen || alertState) return;
      if (!win || win.isDestroyed() || !win.isVisible() || moving) return;
      if (pointInRect(point, win.getBounds(), 2)) return;
      cancelHoverReveal();
      setInset(true, { force: true }).catch(() => undefined);
    }, INSET.leaveDelay);
    return;
  }

  if (Date.now() - insetAt < INSET.cooldown) return;

  // 命中区域比可视窄条略宽一点，鼠标贴到屏边就能把面板拉回来
  const within = pointInRect(point, insetStripOf(win.getBounds(), insetEdge), INSET.hitPadding);
  if (!within) {
    if (restoreTimer) {
      clearTimeout(restoreTimer);
      restoreTimer = null;
    }
    return;
  }
  if (restoreTimer) return;
  restoreTimer = setTimeout(() => {
    restoreTimer = null;
    // 这次展开是“鼠标碰窄条”触发的，先记下来：之后没拖动面板就移开会自动缩回
    setInset(false)
      .then((value) => {
        if (value === false && !insetting) markHoverReveal();
      })
      .catch(() => undefined);
  }, INSET.restoreDelay);
}

function startPointerWatch() {
  if (IS_SMOKE) return; // 冒烟测试用固定坐标直接调用 watchPointer()
  if (pointerTimer) clearInterval(pointerTimer);
  pointerTimer = setInterval(watchPointer, INSET.poll);
  if (typeof pointerTimer.unref === 'function') pointerTimer.unref();
}

function seedSmokeData() {
  const now = Date.now();
  const seed = {
    version: 1,
    settings: {
      autoHide: true,
      sound: false,
      autoLaunch: false
    },
    reminders: [
      {
        id: 'smoke-o',
        title: t('smoke.o.title'),
        note: t('smoke.o.note'),
        dueAt: now - 2 * DAY - 3 * 3600000,
        remindBeforeMin: 0,
        repeat: 'none',
        done: false,
        createdAt: now - 5 * DAY
      },
      {
        id: 'smoke-c',
        title: t('smoke.c.title'),
        note: t('smoke.c.note'),
        dueAt: now + 5 * 3600000,
        remindBeforeMin: 30,
        repeat: 'none',
        done: false,
        createdAt: now
      },
      {
        id: 'smoke-b',
        title: t('smoke.b.title'),
        note: t('smoke.b.note'),
        dueAt: now + 2 * DAY + 3600000,
        remindBeforeMin: 60,
        repeat: 'weekly',
        done: false,
        createdAt: now
      },
      {
        id: 'smoke-a',
        title: t('smoke.a.title'),
        note: t('smoke.a.note'),
        dueAt: now + 10 * DAY,
        remindBeforeMin: 1440,
        repeat: 'none',
        done: false,
        createdAt: now
      },
      {
        id: 'smoke-d',
        title: t('smoke.d.title'),
        note: t('smoke.d.note'),
        dueAt: now + 90 * DAY,
        remindBeforeMin: 0,
        repeat: 'none',
        done: false,
        createdAt: now
      },
      {
        id: 'smoke-e',
        title: t('smoke.e.title'),
        note: t('smoke.e.note'),
        dueAt: now + 2 * DAY,
        remindBeforeMin: 0,
        repeat: 'none',
        done: true,
        doneAt: now - 3600000,
        createdAt: now
      }
    ]
  };
  const file = dataFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(seed, null, 2), 'utf8');
}

function createWindow() {
  const bounds = startupBounds();
  edge = edgeOf(bounds);
  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    title: t('app.title'),
    icon: assetPath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  // 常驻置顶：不再提供关闭置顶的入口
  win.setAlwaysOnTop(true);
  store.updateSettings({ expandedBounds: bounds });
  store.save();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
  });

  // 启动时窗口由我们摆好位置（贴右屏边），别把这次摆位当成“用户拖到屏边”而自动缩进
  markSelfMove(1500);
  win.on('moved', onWindowMoved);

  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    hideWindow();
  });

  win.on('closed', () => {
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (IS_SMOKE) {
    win.webContents.on('console-message', (...args) => {
      const parts = args.slice(1).map((item) => (item && typeof item === 'object' ? JSON.stringify(item) : item));
      console.log('[renderer]', ...parts);
    });
  }
}

// 应用内的法律层：独立窗口（面板只有 348px 宽，读不了长文），文档离线读取，
// 单例复用；再点别的文档时直接把窗口切过去，不叠一堆窗口。
function openLegalWindow(key = 'privacy') {
  const docKey = LEGAL_DOCS[key] ? key : 'privacy';
  if (legalWin && !legalWin.isDestroyed()) {
    if (legalWin.isMinimized()) legalWin.restore();
    legalWin.show();
    legalWin.focus();
    legalWin.webContents.send('legal:show', docKey);
    return legalWin;
  }

  legalWin = new BrowserWindow({
    width: 780,
    height: 640,
    minWidth: 520,
    minHeight: 420,
    title: t('legal.windowTitle'),
    backgroundColor: '#f5f6f8',
    autoHideMenuBar: true,
    show: false,
    // 面板本身 skipTaskbar（只留托盘图标），阅读窗口要能在任务栏里找回来
    icon: assetPath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'legal-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  legalWin.setMenuBarVisibility(false);
  legalWin.loadFile(path.join(__dirname, 'renderer', 'legal', 'legal.html'), { query: { doc: docKey } });
  legalWin.once('ready-to-show', () => {
    if (!legalWin || legalWin.isDestroyed()) return;
    legalWin.show();
    legalWin.focus();
  });
  legalWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  legalWin.on('closed', () => {
    legalWin = null;
  });
  return legalWin;
}

function revealWindow(options = {}) {
  if (!win || win.isDestroyed()) return;
  hideToast();
  leaveInsetSync();
  if (win.isMinimized()) win.restore();
  win.show();
  win.moveTop();
  win.focus();
  notifyInset(); // 同步渲染层状态，避免残留的边缘窄条挡住面板
  if (alertState) {
    if (options.fromToast) {
      // 从任务栏上方的小提醒卡点进来的：那张卡片已经把标题 / 时间 / 倒计时给过了，
      // 面板里不再重复弹一次提醒框，只让对应的计划闪几下指路；
      // 这一次提醒同时就算处理完了（托盘图标停止闪烁，面板再隐藏也不会又弹卡片）
      const id = alertState.id;
      closeAlert({ reinset: false });
      if (!win || win.isDestroyed()) return;
      win.webContents.send('flash-reminder', { id });
      return;
    }
    // 面板曾经隐藏着到点、用户从托盘图标点开：提醒框一起补上
    announceReminder(alertState.id);
    refreshAlert();
    sendChime();
  }
  refreshTray();
}

function hideWindow() {
  if (!win || win.isDestroyed()) return;
  // 先隐藏再复位位置：可见状态下把窗口从屏边挪回原位会闪出一帧完整面板
  const wasInset = insetting;
  win.hide();
  if (wasInset) leaveInsetSync();
  cancelWindowAnimation();
  refreshTray();
  // 面板关掉了、提醒还开着：改由状态栏图标闪烁 + 状态栏上方的小提醒卡接手
  if (alertState) showToast(alertState);
}

function onWindowMoved() {
  if (!win || win.isDestroyed() || moving || insetting) return;
  // 用户真的拖动过面板：悬停展开状态结束，鼠标移开不再自动缩回
  if (!isSelfMove()) cancelHoverReveal();
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || moving || insetting) return;
    // 启动 / 重置 / 吸附 / 滑入滑出都是自己挪的窗口，不当作“用户拖到屏边”
    if (isSelfMove()) return;

    const bounds = win.getBounds();
    const snapped = snapBounds(bounds);
    if (snapped.x !== bounds.x || snapped.y !== bounds.y) {
      markSelfMove();
      moving = true;
      win.setBounds(snapped);
      moving = false;
    }
    edge = edgeOf(snapped);
    store.updateSettings({ expandedBounds: snapped });
    store.save();

    // 拖到屏幕左 / 右 / 上边缘并松手：吸附贴边后自动缩进成边缘窄条
    const anchor = anchorEdgeOf(snapped);
    if (anchor && store.settings.autoHide !== false) {
      setInset(true, { force: true }).catch(() => undefined);
    }
  }, 260);
}

function activeReminders() {
  return store.reminders.filter((item) => !item.done);
}

function nextReminder() {
  return activeReminders().reduce((next, item) => {
    if (!next || item.dueAt < next.dueAt) return item;
    return next;
  }, null);
}

// 一条计划的提醒时机只有两个：
// - 提前时刻（执行时间 - 提前量）：到点提醒一次；保存 / 编辑 / 标记完成等操作永远不会立刻弹提醒；
// - 执行时间：到了执行时间还没标记完成，计划变成「未执行」，并再提醒一次（只提醒这一次）。
//   没设提前量（0）时两个时刻重合，就只在执行时间提醒一次。
// 启动补发（catchUp）：关机 / 休眠期间错过的那一次，只在 24 小时内补一次；更早的不再提醒。
function nextAlertAt(reminder, now, catchUp) {
  const dueAt = reminder.dueAt;
  // 同一次执行的两次提醒（提前 + 到点）都响过了：之后不再有任何后续提醒
  if (reminder.overdueAlerted) return null;
  const leadAt = dueAt - (reminder.remindBeforeMin || 0) * 60000;
  // 提前提醒是否已经响过（notifiedFor 记的是这一次执行的执行时间）。
  // 还早于提前时刻却记着“已提醒”，只可能是被截断的定时器提前弹出来的脏数据，按没提醒处理。
  const leadSent = reminder.notifiedFor === dueAt && now >= leadAt;

  if (!leadSent) {
    // 提前时刻还没到 → 等提前提醒
    if (leadAt > now) return leadAt;
    // 错过了提前时刻（睡着 / 关着应用）→ 24 小时内马上补一次
    if (catchUp && now - leadAt <= DAY) return now + 1200;
  }

  // 到执行时间还没完成 → 提醒一次；提前提醒在同一个时刻响过时不再重复
  if (dueAt > now) return dueAt;
  if (catchUp && leadSent && now - dueAt <= DAY) return now + 1200;
  return null;
}

// 把「还要等多少毫秒」切成定时器能接受的一段：超长等待分段走，避免被截成 1ms 立刻触发。
function timerSlice(wait) {
  return Math.min(Math.max(wait, 0), MAX_TIMER_DELAY);
}

// 给一条计划排一次定时器。等待时间超过定时器上限时先睡满一段再重新排期，
// 只有真正到提醒时刻（或补发）才 fireNotification —— 这样一年后的计划也不会立刻弹。
function armNotification(reminder, fireAt, now) {
  const wait = Math.max(fireAt - now, 600);
  const step = timerSlice(wait);
  const timer = setTimeout(() => {
    // 还没到提醒时刻：只重新排期（顺带也能扛住系统时间回拨）
    if (step < wait) {
      scheduleNotifications();
      return;
    }
    fireNotification(reminder.id, reminder.dueAt);
  }, step);
  if (typeof timer.unref === 'function') timer.unref();
  notifyTimers.push(timer);
}

function scheduleNotifications(options = {}) {
  const catchUp = Boolean(options.catchUp);
  notifyTimers.forEach(clearTimeout);
  notifyTimers = [];
  if (IS_SMOKE) return;

  const now = Date.now();
  for (const reminder of store.reminders) {
    if (reminder.done) continue;
    // 提醒框正开着这一条：等用户关掉后由 closeAlert() 重新排期，别叠加提醒
    if (alertState && alertState.id === reminder.id) continue;

    const fireAt = nextAlertAt(reminder, now, catchUp);
    if (fireAt == null) continue;

    armNotification(reminder, fireAt, now);
  }
}

// 休眠 / 锁屏期间系统会把定时器冻住：唤醒或解锁后立刻重排一遍，
// 把睡梦中错过的提醒（24 小时内）马上补出来，其余的仍按原计划继续。
// 关机再开机不走这里——那是启动时 init() 里的 scheduleNotifications({ catchUp: true })。
function startPowerWatch() {
  if (IS_SMOKE) return;
  const resync = (reason) => {
    scheduleNotifications({ catchUp: true });
    refreshTray();
    console.log(t('log.powerResync'), reason);
  };
  powerMonitor.on('resume', () => resync(t('power.resume')));
  powerMonitor.on('unlock-screen', () => resync(t('power.unlock')));
}

function fireNotification(id, dueAt) {
  const reminder = store.reminders.find((item) => item.id === id);
  if (!reminder || reminder.done) return;
  if (reminder.dueAt !== dueAt) return;

  const now = Date.now();
  // 只在 24 小时内补发；更早的就算了，卡片上仍会标「未执行」
  if (now - dueAt > DAY) return;
  // 同一次执行的两次提醒都响过（提前 + 到点）→ 任何残留定时器都不再弹
  if (reminder.overdueAlerted) return;

  // 兜底：定时器被截断 / 系统时间跳变时可能提前回调，没到提醒时刻就只重新排期
  const leadAt = reminder.dueAt - (reminder.remindBeforeMin || 0) * 60000;
  const leadSent = reminder.notifiedFor === dueAt && now >= leadAt;
  if ((!leadSent && now < leadAt) || (leadSent && now < dueAt)) {
    scheduleNotifications();
    return;
  }

  reminder.notifiedFor = dueAt;
  // 到了执行时间（或之后才补发）的这一次就是「未执行」提醒，每条计划只发一次
  if (now >= dueAt) reminder.overdueAlerted = true;
  store.save();
  if (win && !win.isDestroyed()) win.webContents.send('reminders:changed', store.reminders);

  // 不再调用系统通知：Windows 会把 toast 记进右下角的通知中心，
  // 这里改成项目自己的两种提醒形态（见 startAlert）
  startAlert(reminder).catch(() => undefined);
  // 排下一次：提前提醒响过后，执行时间还没到就再排一次「未执行」提醒
  scheduleNotifications();
  refreshTray();
}

// 到点提醒只有两种形态：
// - 面板收起（隐藏）时：整颗状态栏（托盘）图标一直闪，等用户点开；
//   任务栏图标正上方同时弹一张小提醒卡，点卡片打开面板——卡片已经给过信息，
//   所以面板里不再重复弹提醒框，只让对应的计划闪三下（flash-reminder）；
// - 面板可见时：窄条先闪两下（如果正处于缩进），再整块弹出提醒框（计划条不闪）。
// 点提醒框右上角 X → 提醒框关闭、闪烁停止、缩进进来的还会缩回边缘条。
function sendAlerting(active) {
  if (win && !win.isDestroyed()) win.webContents.send('alert:blink', Boolean(active));
}

function refreshAlert() {
  if (win && !win.isDestroyed()) win.webContents.send('alert:show', alertState);
}

function sendChime() {
  if (win && !win.isDestroyed()) win.webContents.send('alert:chime');
}

// 到点提醒：整颗托盘图标一明一灭地闪（和微信那类应用一样），亮帧是常态铃铛，暗帧是一张全透明的同尺寸图。
// 不是“铃铛上挂个红点”那种局部闪：那种在小尺寸里根本看不出来。
function startTrayBlink() {
  if (!tray || tray.isDestroyed() || !trayBlinkOffImage) return;
  if (trayBlinkTimer) return;
  trayBlinkLit = true;
  tray.setImage(trayNormalImage);
  trayBlinkTimer = setInterval(() => {
    if (!tray || tray.isDestroyed()) {
      stopTrayBlink();
      return;
    }
    trayBlinkLit = !trayBlinkLit;
    tray.setImage(trayBlinkLit ? trayNormalImage : trayBlinkOffImage);
  }, 620);
  if (typeof trayBlinkTimer.unref === 'function') trayBlinkTimer.unref();
  // 一直闪下去太吵：30 秒后自动停，但提醒框 / 待办状态仍然保留
  if (trayBlinkStopTimer) clearTimeout(trayBlinkStopTimer);
  trayBlinkStopTimer = setTimeout(() => {
    trayBlinkStopTimer = null;
    stopTrayBlink();
    refreshTray();
  }, 30000);
  if (typeof trayBlinkStopTimer.unref === 'function') trayBlinkStopTimer.unref();
}

function stopTrayBlink() {
  if (trayBlinkTimer) {
    clearInterval(trayBlinkTimer);
    trayBlinkTimer = null;
  }
  if (trayBlinkStopTimer) {
    clearTimeout(trayBlinkStopTimer);
    trayBlinkStopTimer = null;
  }
  trayBlinkLit = false;
  if (tray && !tray.isDestroyed() && trayNormalImage) tray.setImage(trayNormalImage);
}

async function startAlert(reminder) {
  if (!reminder) return null;
  alertState = {
    id: reminder.id,
    title: reminder.title,
    dueAt: reminder.dueAt,
    note: reminder.note || '',
    repeat: repeatLabel(reminder.repeat)
  };
  startTrayBlink();

  if (!win || win.isDestroyed() || !win.isVisible()) {
    // 面板关闭时：状态栏图标闪烁 + 在任务栏图标正上方弹一张小提醒卡
    //（标题 / 执行时间 / 倒计时），点卡片打开面板，点卡片上的 X 关掉提示并停止闪烁
    showToast(alertState);
    return alertState;
  }

  const current = alertState;
  if (insetting) {
    alertInsetReturn = true;
    sendAlerting(true);
    await wait(1260);
    if (alertState !== current) return null; // 闪烁期间被关掉了
    sendAlerting(false);
    if (!win || win.isDestroyed()) return null;
  }
  announceReminder(reminder.id);
  refreshAlert();
  sendChime();
  return alertState;
}

function closeAlert(options = {}) {
  const had = Boolean(alertState);
  alertState = null;
  sendAlerting(false);
  stopTrayBlink();
  hideToast();
  refreshAlert();
  const shouldReturn = alertInsetReturn;
  alertInsetReturn = false;
  if (had && options.reinset !== false && shouldReturn && win && !win.isDestroyed() && win.isVisible() && !insetting) {
    setInset(true, { force: true }).catch(() => undefined);
  }
  // 关掉提醒框后重新排期：计划还没完成时，执行时间那一刻还会再提醒一次（未执行提醒）
  scheduleNotifications();
  refreshTray();
}

// 到点提醒：展开面板（必要时取消缩进）、置顶并滚到对应的计划（不再让计划条闪烁）
function announceReminder(id) {
  if (!win || win.isDestroyed()) return;
  cancelInsetTimers();
  // 缩进状态下先复位到缩进前的位置再弹出，避免面板在屏边只露出一条边
  leaveInsetSync();
  if (!win.isVisible()) win.show();
  notifyInset();
  win.setAlwaysOnTop(true);
  win.moveTop();
  win.focus();
  win.webContents.send('focus-reminder', { id });
}

// —— 任务栏图标上方的小提醒卡 ——
// 面板关闭（只留状态栏）时到点：状态栏图标闪烁，同时在这颗图标正上方弹一张小卡片，
// 只写三样东西——计划标题、执行时间、实时倒计时。点卡片打开面板，点卡片上的 X 关闭提示并停止闪烁。

function toastPage() {
  return path.join(__dirname, 'renderer', 'toast.html');
}

function toastPayload(state) {
  if (!state) return null;
  return {
    title: state.title || t('alert.title'),
    dueAt: Number(state.dueAt) || Date.now(),
    sound: store ? store.settings.sound !== false : true
  };
}

// 卡片贴在任务栏图标正上方：水平居中对齐托盘图标，底边留 8px 不压住任务栏
function toastBounds() {
  const width = TOAST.width;
  const height = TOAST.height;
  const { workArea } = screen.getPrimaryDisplay();
  let centerX = workArea.x + workArea.width - width / 2 - 24;
  let bottom = workArea.y + workArea.height;
  if (tray && !tray.isDestroyed()) {
    try {
      const box = tray.getBounds();
      if (box && box.width > 0 && box.height > 0) {
        centerX = box.x + box.width / 2;
        // 托盘图标本身在任务栏里：卡片整体放到它上面，不压任务栏
        bottom = Math.min(bottom, box.y);
      }
    } catch (error) {
      // 部分托盘实现拿不到图标位置，退回工作区右下角
    }
  }
  const minX = workArea.x + 8;
  const maxX = workArea.x + workArea.width - width - 8;
  const minY = workArea.y + 8;
  const maxY = workArea.y + workArea.height - height;
  return {
    x: toInt(clamp(centerX - width / 2, minX, maxX), maxX),
    y: toInt(clamp(bottom - height - TOAST.gap, minY, maxY), maxY),
    width,
    height
  };
}

function createToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastReady = false;
  toastWin = new BrowserWindow({
    width: TOAST.width,
    height: TOAST.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    title: t('toast.pageTitle'),
    webPreferences: {
      preload: path.join(__dirname, 'toast-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  // 卡片压在其他窗口（含任务栏）之上；出现时不抢焦点，用户正在打字也不会被打断
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  toastWin.on('closed', () => {
    toastWin = null;
    toastReady = false;
    toastPending = null;
  });
  toastWin.webContents.on('did-finish-load', () => {
    toastReady = true;
    if (!toastPending || !toastWin || toastWin.isDestroyed()) return;
    const payload = toastPending;
    toastPending = null;
    toastWin.webContents.send('toast:show', payload);
  });
  toastWin.loadFile(toastPage());
  return toastWin;
}

function showToast(state) {
  const payload = toastPayload(state);
  if (!payload) return;
  const target = createToastWindow();
  try {
    target.setBounds(toastBounds());
  } catch (error) {
    console.warn(t('log.toastFailed'), error.message);
  }
  if (toastReady) target.webContents.send('toast:show', payload);
  else toastPending = payload;
  if (target.isVisible()) target.moveTop();
  else target.showInactive();
}

function hideToast() {
  if (!toastWin || toastWin.isDestroyed()) return;
  if (toastWin.isVisible()) toastWin.hide();
}

function createTray() {
  trayNormalImage = nativeImage.createFromPath(assetPath('tray.png'));
  if (trayNormalImage.isEmpty()) trayNormalImage = nativeImage.createFromPath(assetPath('icon.png'));
  // 到点提醒时整颗托盘图标一明一灭地闪：亮帧就是常态铃铛，暗帧是一张同尺寸的全透明图
  //（切过去那一格暂时空掉、再切回来），所以看起来是整个图标在闪，而不是铃铛上多一颗红点
  trayBlinkOffImage = nativeImage.createFromPath(assetPath('tray-blink.png'));
  if (trayBlinkOffImage.isEmpty()) trayBlinkOffImage = nativeImage.createEmpty();
  tray = new Tray(trayNormalImage);
  tray.on('click', () => {
    if (!win) return;
    if (win.isVisible()) hideWindow();
    else revealWindow();
  });
  tray.on('double-click', () => revealWindow());
  refreshTray();
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  const active = activeReminders();
  const next = nextReminder();
  tray.setToolTip(
    next
      ? t('tray.modulesTitle', { title: truncate(next.title, 16), relative: relativeText(next.dueAt) })
      : t('tray.nothing')
  );

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('tray.activeCount', { count: active.length }), enabled: false },
      { type: 'separator' },
      {
        label: win && win.isVisible() ? t('tray.hide') : t('tray.show'),
        click: () => {
          if (win && win.isVisible()) hideWindow();
          else revealWindow();
        }
      },
      {
        label: t('tray.newPlan'),
        click: () => {
          revealWindow();
          if (win) win.webContents.send('ui:new');
        }
      },
      {
        label: t('tray.resetPosition'),
        click: () => resetPosition()
      },
      { type: 'separator' },
      {
        label: t('tray.autoHide'),
        type: 'checkbox',
        checked: store.settings.autoHide !== false,
        click: (item) => updateSettingsPatch({ autoHide: item.checked })
      },
      {
        label: t('tray.autoLaunch'),
        type: 'checkbox',
        checked: Boolean(store.settings.autoLaunch),
        enabled: app.isPackaged,
        click: (item) => updateSettingsPatch({ autoLaunch: item.checked })
      },
      { type: 'separator' },
      { label: t('tray.openData'), click: openDataFolder },
      { label: t('tray.legal'), click: () => openLegalWindow('privacy') },
      {
        label: t('tray.quit'),
        click: () => {
          quitting = true;
          app.quit();
        }
      }
    ])
  );
}

function updateSettingsPatch(patch) {
  const settings = store.updateSettings(patch || {});
  store.save();
  applySettings();
  refreshTray();
  return settings;
}

function applySettings() {
  if (win && !win.isDestroyed()) {
    // 始终置顶，设置里不再提供开关
    win.setAlwaysOnTop(true);
  }
  if (store.settings.autoHide === false && insetting) {
    leaveInsetSync();
  }
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(store.settings.autoLaunch) });
    } catch (error) {
      console.warn('[autolaunch]', error.message);
    }
  }
}

function openDataFolder() {
  const dir = path.dirname(dataFile());
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
}

function resetPosition() {
  // 复位到“启动位置”：贴住屏幕右侧、垂直居中（沿用上次高度）
  leaveInsetSync();
  cancelWindowAnimation();
  store.updateSettings({ expandedBounds: null });
  const target = startupBounds();
  edge = edgeOf(target);
  if (win && !win.isDestroyed()) {
    markSelfMove(1200);
    win.setBounds(target);
    store.updateSettings({ expandedBounds: target });
    notifyInset();
  }
  store.save();
  refreshTray();
  return { inset: insetting, edge };
}

function registerIpc() {
  // 沙箱里的 preload 用同步 IPC 取一次语言包（渲染进程不能 require 本地模块）
  ipcMain.on('i18n:payload', (event) => {
    event.returnValue = i18n.payload();
  });

  ipcMain.handle('app:get-state', () => ({
    reminders: store.reminders,
    settings: store.settings,
    inset: insetting,
    edge,
    alert: alertState,
    version: app.getVersion(),
    canAutoLaunch: app.isPackaged,
    isSmoke: IS_SMOKE
  }));

  ipcMain.handle('reminders:save', (event, list) => {
    if (!Array.isArray(list)) throw new Error(t('main.invalidData'));
    store.reminders = list;
    store.save();
    // 提醒框对应的计划被完成 / 删除后，提醒框一起收掉（不用再缩回去）
    if (alertState && !store.reminders.some((item) => item.id === alertState.id && !item.done)) {
      closeAlert({ reinset: false });
    }
    scheduleNotifications();
    refreshTray();
    return store.reminders;
  });

  ipcMain.handle('settings:update', (event, patch) => updateSettingsPatch(patch));

  ipcMain.handle('window:set-inset', (event, value) => setInset(Boolean(value)));

  // 状态栏上方的小提醒卡：点卡片本身打开面板——卡片已经给过标题 / 时间 / 倒计时，
  // 面板里不再重复弹提醒框，只把对应的计划闪几下；点卡片上的 X 关掉提示并停掉图标闪烁
  ipcMain.on('toast:open', () => {
    hideToast();
    revealWindow({ fromToast: true });
  });

  ipcMain.on('toast:close', () => {
    hideToast();
    closeAlert({ reinset: false });
  });

  // 弹窗（编辑 / 设置）打开时不自动缩进，且立即取消待执行的缩进
  ipcMain.on('ui:modal', (event, open) => {
    modalOpen = Boolean(open);
    if (modalOpen) cancelInsetTimers();
  });

  ipcMain.on('alert:close', () => closeAlert({ reinset: true }));

  // 法律信息：设置里的入口、托盘菜单、阅读窗口自己的按钮都走这几条通道
  ipcMain.on('legal:open', (event, key) => {
    openLegalWindow(typeof key === 'string' ? key : 'eula');
  });

  ipcMain.handle('legal:read', (event, key) => readLegalDoc(typeof key === 'string' ? key : ''));

  ipcMain.handle('legal:reveal', (event, key) => {
    const file = legalDocPath(typeof key === 'string' ? key : '');
    if (!file || !fs.existsSync(file)) return false;
    shell.showItemInFolder(file);
    return true;
  });

  // 阅读窗口里的链接一律交给系统浏览器，且只放行官网 / 官方仓库
  ipcMain.on('legal:open-site', (event, url) => {
    if (!isAllowedLegalLink(url)) return;
    shell.openExternal(String(url)).catch(() => undefined);
  });

  ipcMain.on('legal:close', () => {
    if (legalWin && !legalWin.isDestroyed()) legalWin.close();
  });

  ipcMain.on('window:hide', () => hideWindow());

  ipcMain.on('app:quit', () => {
    quitting = true;
    app.quit();
  });
}

async function init() {
  // 语言必须在创建任何窗口 / 托盘之前定下来：
  // 环境变量 → 构建时写入的语言戳 → 系统语言 → 中文
  i18n.setLocale(i18n.resolve(app.getLocale()));
  process.env.PLANNUDGE_LOCALE = i18n.getLocale();

  if (IS_SMOKE) seedSmokeData();

  store = new Store(dataFile());
  migrateLegacyData();
  store.load();

  registerIpc();
  createWindow();
  createTray();
  applySettings();
  startPointerWatch();
  // 启动时才补发关机期间错过的提醒；之后保存 / 编辑都不会立刻弹提醒
  scheduleNotifications({ catchUp: true });
  // 休眠唤醒 / 解锁后立即再补一次（睡着的这段时间算“关机期间”）
  startPowerWatch();

  trayTimer = setInterval(refreshTray, 30000);
  if (typeof trayTimer.unref === 'function') trayTimer.unref();

  if (IS_SMOKE) {
    runSmokeTests().catch((error) => {
      console.error('[smoke] ERROR', error);
      app.exit(1);
    });
  }
}

if (IS_SMOKE || app.requestSingleInstanceLock()) {
  app.on('second-instance', () => revealWindow());
  app.whenReady().then(init);
} else {
  app.quit();
}

app.on('window-all-closed', () => {
  // 常驻托盘：窗口被关闭时仅隐藏，不退出应用
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  if (trayTimer) clearInterval(trayTimer);
  if (pointerTimer) clearInterval(pointerTimer);
  if (moveTimer) clearTimeout(moveTimer);
  stopTrayBlink();
  cancelWindowAnimation();
  cancelInsetTimers();
  cancelHoverReveal();
  notifyTimers.forEach(clearTimeout);
  if (toastWin && !toastWin.isDestroyed()) {
    toastWin.destroy();
    toastWin = null;
  }
  if (legalWin && !legalWin.isDestroyed()) {
    legalWin.destroy();
    legalWin = null;
  }
});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 英文构建的冒烟测试：只验证「界面里没有一个中文字符」+ 关键交互，
// 中文的几百条断言仍由 npm run smoke（zh）覆盖。
async function runEnglishSmokeTests() {
  const errors = [];
  try {
    if (!win) throw new Error('main window was not created');
    if (win.webContents.isLoading()) {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    }
    await wait(900);

    const snapshot = await win.webContents.executeJavaScript(`(() => {
      const cjk = /[\\u4e00-\\u9fff]/;
      const texts = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const value = String(node.nodeValue || '').trim();
        if (value) texts.push(value);
        node = walker.nextNode();
      }
      const badTexts = texts.filter((value) => cjk.test(value));
      const badAttrs = [];
      document.querySelectorAll('[title], [aria-label], [placeholder]').forEach((el) => {
        ['title', 'aria-label', 'placeholder'].forEach((name) => {
          const value = el.getAttribute(name);
          if (value && cjk.test(value)) badAttrs.push(name + '=' + value);
        });
      });
      const pick = (selector) => {
        const el = document.querySelector(selector);
        return el ? String(el.textContent || '').trim() : '';
      };
      return {
        locale: (window.plannudge && window.plannudge.i18n && window.plannudge.i18n.locale) || '?',
        htmlLang: document.documentElement.lang,
        docTitle: document.title,
        textCount: texts.length,
        badTexts: badTexts.slice(0, 6),
        badTextCount: badTexts.length,
        badAttrs: badAttrs.slice(0, 6),
        quickAdd: pick('#btnQuickAdd'),
        activeTab: pick('#viewTabs [data-view="active"]'),
        doneTab: pick('#viewTabs [data-view="done"]'),
        cardCount: document.querySelectorAll('#list .card[data-id]').length,
        firstWhen: pick('#list .card .when'),
        urgentCaption: pick('#list .card[data-id="smoke-c"] .cd-caption'),
        overdueRibbon: pick('#list .card.sev-overdue .overdue-ribbon')
      };
    })()`);

    if (snapshot.locale !== 'en') errors.push('renderer locale is not en: ' + snapshot.locale);
    if (snapshot.htmlLang !== 'en') errors.push('<html lang> is not en: ' + snapshot.htmlLang);
    if (snapshot.badTextCount) {
      errors.push('Chinese text visible (' + snapshot.badTextCount + '): ' + snapshot.badTexts.join(' | '));
    }
    if (snapshot.badAttrs.length) errors.push('Chinese attribute text: ' + snapshot.badAttrs.join(' | '));
    if (snapshot.quickAdd.indexOf('New plan') === -1) errors.push('quick-add button is not English: ' + snapshot.quickAdd);
    if (snapshot.activeTab.indexOf('Active') === -1) errors.push('active tab is not English: ' + snapshot.activeTab);
    if (snapshot.doneTab.indexOf('Done') === -1) errors.push('done tab is not English: ' + snapshot.doneTab);
    if (snapshot.cardCount !== 5) errors.push('expected 5 active cards, got ' + snapshot.cardCount);
    if (!/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4} · \d{2}:\d{2}$/.test(snapshot.firstWhen)) {
      errors.push('card due date is not in the English format: ' + snapshot.firstWhen);
    }
    if (!snapshot.urgentCaption) errors.push('card countdown caption is empty');
    if (snapshot.overdueRibbon !== 'Not done') errors.push('overdue sash is not English: ' + snapshot.overdueRibbon);
    if (!win.isVisible()) errors.push('panel is not visible');
    if (!win.isAlwaysOnTop()) errors.push('panel is not always on top');

    // 设置弹窗：三个开关都应是英文
    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('[data-action="settings"]').click(); return true; })()`
    );
    await wait(400);
    const settings = await win.webContents.executeJavaScript(`(() => {
      const titles = Array.from(document.querySelectorAll('#settingsOverlay .switch-line strong')).map((el) => el.textContent.trim());
      return {
        titles,
        version: (document.querySelector('.version-line') || {}).textContent || '',
        legal: Array.from(document.querySelectorAll('#settingsOverlay [data-legal]')).map((el) => el.textContent.trim()),
        aboutLink: ((document.querySelector('#aboutOpen') || {}).textContent || '').trim(),
        aboutLinkHint: ((document.querySelector('#aboutOpen') || {}).getAttribute('title') || '').trim(),
        chips: document.querySelectorAll('#settingsOverlay .legal-links').length,
        aboutHint: ((document.querySelector('#aboutHint') || {}).textContent || '').trim(),
        aboutSite: ((document.querySelector('#aboutSite') || {}).textContent || '').trim().replace(/\\s+/g, ' ')
      };
    })()`);
    if (settings.titles.length !== 3) errors.push('settings should expose 3 switches, got ' + settings.titles.length);
    if (settings.titles.join('|').indexOf('Launch at login') === -1) {
      errors.push('settings labels are not English: ' + settings.titles.join(' | '));
    }
    if (settings.legal.length !== 1) errors.push('settings should expose one About link, got ' + settings.legal.length);
    if (settings.legal.join('|') !== 'About') {
      errors.push('the About link is not English: ' + settings.legal.join(' | '));
    }
    if (settings.chips !== 0) errors.push('settings still lists individual legal chips: ' + settings.chips);
    // 「关于」分区：左边只有一个 About 超链接（带英文悬停说明），右上角一行只有官网 + 版权
    if (settings.aboutLink !== 'About') errors.push('about link text is not English: ' + settings.aboutLink);
    if (settings.aboutLinkHint.indexOf('privacy policy') === -1) {
      errors.push('about link tooltip is not English: ' + settings.aboutLinkHint);
    }
    if (settings.aboutHint.indexOf('Fully offline') === -1) {
      errors.push('about section hint is not English: ' + settings.aboutHint);
    }
    if (settings.aboutSite.indexOf('bluepod.com.cn') === -1) {
      errors.push('about section does not show the site / copyright: ' + settings.aboutSite);
    }

    // 法律信息阅读窗口：英文构建必须选英文文档（docs/EULA.md），不能混进中文版
    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('#aboutOpen').click(); return true; })()`
    );
    await wait(900);
    if (!legalWin || legalWin.isDestroyed()) {
      errors.push('legal window did not open');
    } else {
      const legalDoc = await legalWin.webContents.executeJavaScript(`(async () => {
        document.querySelector('#legalTabs [data-doc="eula"]').click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const text = String((document.querySelector('#legalBody') || {}).textContent || '');
        return {
          meta: ((document.querySelector('#legalDocMeta') || {}).textContent || '').trim(),
          head: text.slice(0, 300),
          length: text.length
        };
      })()`);
      if (legalDoc.length < 2000) errors.push('legal document body is too short: ' + legalDoc.length);
      // The English EULA quotes the Chinese product name once (trademark rule), so a blanket
      // CJK check is wrong here — check that the English file was picked and is what rendered.
      if (legalDoc.meta.indexOf('EULA.md') !== 0) {
        errors.push('English build picked the wrong legal file: ' + legalDoc.meta);
      }
      if (legalDoc.head.indexOf('End-User Licence') === -1 && legalDoc.head.indexOf('End User') === -1) {
        errors.push('English build did not render the English EULA: ' + legalDoc.head.slice(0, 80));
      }
      legalWin.close();
      await wait(200);
    }

    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('#settingsOverlay [data-close]').click(); return true; })()`
    );
    await wait(300);

    if (errors.length) {
      console.error('[smoke:en] FAIL\n - ' + errors.join('\n - '));
      setTimeout(() => app.exit(1), 200);
      return;
    }
    console.log('[smoke:en] PASS：英文界面无中文残留（文本 ' + snapshot.textCount + ' 条、属性 0 条）、设置与标签均为英文、卡片日期为英文格式。');
    setTimeout(() => app.exit(0), 200);
  } catch (error) {
    console.error('[smoke:en] ERROR', error);
    setTimeout(() => app.exit(1), 200);
  }
}

async function runSmokeTests() {
  if (i18n.getLocale() === 'en') {
    await runEnglishSmokeTests();
    return;
  }
  const errors = [];
  try {
    if (!win) throw new Error('窗口未创建');
    if (win.webContents.isLoading()) {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    }
    await wait(1200);

    // 可选：PLANNUDGE_SMOKE_SHOT=<目录> 时把各个状态截图，便于人工核对视觉
    const shotDir = process.env.PLANNUDGE_SMOKE_SHOT;
    const shoot = async (name, prep) => {
      if (!shotDir) return;
      if (prep) {
        await win.webContents.executeJavaScript(prep);
        await wait(240);
      }
      const image = await win.webContents.capturePage();
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, `${name}.png`), image.toPNG());
    };

    // 状态栏上方的小提醒卡是独立窗口，单独截图
    const shootToast = async (name) => {
      if (!shotDir || !toastWin || toastWin.isDestroyed()) return;
      const image = await toastWin.webContents.capturePage();
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, `${name}.png`), image.toPNG());
    };

    // 法律信息阅读窗口是独立窗口，同样单独截图
    const shootLegal = async (name) => {
      if (!shotDir || !legalWin || legalWin.isDestroyed()) return;
      const image = await legalWin.webContents.capturePage();
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, `${name}.png`), image.toPNG());
    };

    // 模拟“用户把面板拖到某处再松手”。Windows 上程序化挪窗口不会触发 'moved'
    //（只有真实拖动松手才会），所以这里清掉 self-move 标记后再手动触发一次松手处理。
    const dragTo = (bounds) => {
      selfMoveUntil = 0;
      win.setBounds(bounds);
      onWindowMoved();
      return bounds;
    };

    const initial = await win.webContents.executeJavaScript(`(() => {
      const cards = Array.from(document.querySelectorAll('#list .card'));
      const rectOf = (el) => (el ? el.getBoundingClientRect() : null);
      return {
        count: cards.length,
        order: cards.map((card) => card.dataset.id),
        classes: cards.map((card) => card.className),
        countdowns: cards.map((card) => {
          const el = card.querySelector('.countdown');
          return el ? el.textContent.trim() : '';
        }),
        fills: cards.map((card) => getComputedStyle(card).backgroundColor),
        titleSizes: cards.map((card) => {
          const el = card.querySelector('.card-title');
          return el ? parseFloat(getComputedStyle(el).fontSize) || 0 : 0;
        }),
        countdownSizes: cards.map((card) => {
          const el = card.querySelector('.countdown b');
          return el ? parseFloat(getComputedStyle(el).fontSize) || 0 : 0;
        }),
        warnFlags: cards.map((card) => {
          const el = card.querySelector('.card-title .warn-flag');
          return el ? getComputedStyle(el).display !== 'none' : false;
        }),
        ribbons: cards.map((card) => {
          const el = card.querySelector('.overdue-ribbon');
          if (!el) return null;
          const style = getComputedStyle(el);
          const box = rectOf(el);
          const cardBox = rectOf(card);
          const title = card.querySelector('.card-title');
          const side = card.querySelector('.card-side');
          return {
            visible: style.display !== 'none',
            background: style.backgroundColor,
            color: style.color,
            text: el.textContent.replace(/\\s+/g, ' ').trim(),
            transform: style.transform,
            hasSvg: Boolean(el.querySelector('svg')),
            clipped: cardBox && box ? Math.round(box.right - cardBox.right) : -1,
            cardOverflow: getComputedStyle(card).overflow,
            titlePadding: title ? Math.round(parseFloat(getComputedStyle(title).paddingRight) || 0) : 0,
            sideHidden: side ? getComputedStyle(side).display === 'none' : true,
            noteClear: (() => {
              const note = card.querySelector('.card-note');
              if (!note) return true;
              return (parseFloat(getComputedStyle(note).paddingRight) || 0) >= 28;
            })(),
            actionsOnTop: (() => {
              const bar = card.querySelector('.card-actions');
              const barZ = bar ? parseInt(getComputedStyle(bar).zIndex, 10) || 0 : 0;
              const ribbonZ = parseInt(style.zIndex, 10) || 0;
              return barZ > ribbonZ;
            })()
          };
        }),
        listStyle: (() => {
          const el = document.querySelector('#list');
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            background: style.backgroundColor,
            image: style.backgroundImage,
            shadow: style.boxShadow,
            radius: style.borderTopLeftRadius
          };
        })(),
        // 只量内容块：到点卡片的斜绑带是故意探出卡片再被裁掉的，不能算溢出
        overflows: cards.map((card) => {
          const measure = (el) => {
            if (!el || getComputedStyle(el).display === 'none') return 0;
            return el.scrollWidth - el.clientWidth;
          };
          return Math.max(
            measure(card.querySelector('.card-main')),
            measure(card.querySelector('.card-side'))
          );
        }),
        layout: (() => {
          const rect = (el) => (el ? el.getBoundingClientRect() : null);
          const list = document.querySelector('#list');
          const listBox = rect(list);
          const titlebarBox = rect(document.querySelector('#titlebar'));
          const footerBox = rect(document.querySelector('.footer'));
          const panelBox = rect(document.querySelector('#panel'));
          // 标题 / 倒计时列按第二张（未到点）计划量，到点卡片的右侧列是隐藏的
          const sample = cards[1] || cards[0];
          const titleBox = rect(sample && sample.querySelector('.card-title'));
          const sideBox = rect(sample && sample.querySelector('.card-side'));
          return {
            panelHeight: panelBox ? Math.round(panelBox.height) : 0,
            listHeight: listBox ? Math.round(listBox.height) : 0,
            listTop: listBox ? Math.round(listBox.top) : 0,
            listBottom: listBox ? Math.round(listBox.bottom) : 0,
            titlebarBottom: titlebarBox ? Math.round(titlebarBox.bottom) : 0,
            footerTop: footerBox ? Math.round(footerBox.top) : 0,
            panelBottom: panelBox ? Math.round(panelBox.bottom) : 0,
            titleRight: titleBox ? Math.round(titleBox.right) : 0,
            sideLeft: sideBox ? Math.round(sideBox.left) : 0,
            scrolls: list ? list.scrollHeight > list.clientHeight + 1 : false
          };
        })(),
        stars: document.querySelectorAll('#list .star').length
      };
    })()`);

    if (initial.count !== 5) errors.push('初始卡片数量应为 5，实际 ' + initial.count);
    if (initial.order.join(',') !== 'smoke-o,smoke-c,smoke-b,smoke-a,smoke-d') {
      errors.push('列表未按执行时间排序：' + initial.order.join(','));
    }
    if (!String(initial.classes[0]).includes('sev-overdue')) {
      errors.push('到点未完成的计划未标记为 sev-overdue：' + initial.classes[0]);
    }
    if (!String(initial.classes[1]).includes('sev-urgent')) {
      errors.push('24 小时内的计划未标记为紧急：' + initial.classes[1]);
    }
    if (!/^\d{2}:\d{2}:\d{2}$/.test(initial.countdowns[1])) {
      errors.push('24 小时内的计划未在右侧显示倒计时：' + initial.countdowns[1]);
    }
    if (!String(initial.classes[2]).includes('sev-soon')) {
      errors.push('3 天内的计划颜色分级不正确：' + initial.classes[2]);
    }
    if (!String(initial.classes[3]).includes('sev-month')) {
      errors.push('30 天内的计划颜色分级不正确：' + initial.classes[3]);
    }
    if (!String(initial.classes[4]).includes('sev-later')) {
      errors.push('超过 30 天的计划颜色分级不正确：' + initial.classes[4]);
    }
    if (initial.fills.some((fill) => !fill || fill === 'rgba(0, 0, 0, 0)' || fill === 'transparent')) {
      errors.push('计划条没有填充颜色：' + initial.fills.join(' | '));
    }
    if (new Set(initial.fills).size < 4) {
      errors.push('不同时效的计划条颜色未区分：' + initial.fills.join(' | '));
    }
    if (initial.fills[3] !== initial.fills[2]) {
      errors.push('1 个月内的计划应为同一档黄色：' + initial.fills[2] + ' vs ' + initial.fills[3]);
    }
    if (initial.titleSizes.some((size) => size < 16)) {
      errors.push('计划名称字号过小：' + initial.titleSizes.join(','));
    }
    // 到点未完成的卡片（序号 0）不显示任何计时，其余卡片仍保留放大的倒计时
    if (initial.countdowns[0] !== '') {
      errors.push('到点未完成的计划不应再显示计时：' + initial.countdowns[0]);
    }
    const timedSizes = initial.countdownSizes.slice(1);
    if (timedSizes.some((size) => size < 20)) {
      errors.push('倒计时字号过小：' + timedSizes.join(','));
    }
    if (!initial.warnFlags[0]) errors.push('到点未完成的计划名前面没有叹号三角图标');
    if (initial.warnFlags.slice(1).some(Boolean)) errors.push('未到点的计划不应显示叹号三角图标');
    if (initial.stars > 0) errors.push('计划名称前面不应再显示五角星：' + initial.stars);

    // 「距执行」按日历日相减：28 号 = 30 天后、29 号 = 31 天后；当天 0 天、跨 0 点 1 天
    const dayMath = await win.webContents.executeJavaScript(`(() => {
      const now = new Date(2026, 10, 28, 15, 40).getTime();
      const at = (month, day, hour, minute) => new Date(2026, month - 1, day, hour, minute).getTime();
      const card28 = countdownOf({ dueAt: at(12, 28, 18, 30), done: false }, now);
      const card29 = countdownOf({ dueAt: at(12, 29, 6, 0), done: false }, now);
      return {
        days28: card28.value,
        unit28: card28.unit,
        days29: card29.value,
        gapSameDay: calendarDayGap(at(11, 28, 23, 50), now),
        gapNextDay: calendarDayGap(at(11, 29, 0, 10), now),
        sev28: severityOf({ dueAt: at(12, 28, 18, 30), done: false }, now).key,
        sev29: severityOf({ dueAt: at(12, 29, 6, 0), done: false }, now).key
      };
    })()`);
    if (dayMath.days28 !== '30' || dayMath.unit28 !== '天') {
      errors.push('12月28日到点应显示「30 天」：' + dayMath.days28 + dayMath.unit28);
    }
    if (dayMath.days29 !== '31') errors.push('12月29日到点应显示「31 天」：' + dayMath.days29);
    if (dayMath.gapSameDay !== 0) errors.push('当天到点应算作 0 天：' + dayMath.gapSameDay);
    if (dayMath.gapNextDay !== 1) errors.push('跨过 0 点应算作 1 天：' + dayMath.gapNextDay);
    if (dayMath.sev28 !== 'month' || dayMath.sev29 !== 'later') {
      errors.push('按日历日分级不对：' + dayMath.sev28 + ' / ' + dayMath.sev29);
    }

    const ribbon = initial.ribbons[0];
    if (!ribbon || !ribbon.visible) errors.push('到点未完成的计划没有右上角黄底斜绑带');
    else {
      const rgb = String(ribbon.background)
        .replace(/[^0-9,]/g, '')
        .split(',')
        .map(Number);
      if (!(rgb[0] === 255 && rgb[1] === 210 && rgb[2] >= 60 && rgb[2] <= 69)) {
        errors.push('未执行绑带不是黄底：' + ribbon.background);
      }
      if (String(ribbon.color).replace(/[^0-9,]/g, '') !== '35,27,0') {
        errors.push('未执行绑带不是黑字：' + ribbon.color);
      }
      if (ribbon.text !== '未执行') {
        errors.push('斜绑带文字应为「未执行」：' + JSON.stringify(ribbon.text));
      }
      if (/\d/.test(ribbon.text)) {
        errors.push('斜绑带上不应再出现任何计时数字：' + ribbon.text);
      }
      if (ribbon.hasSvg) errors.push('斜绑带的“未执行”文字前面不应再带叹号图标');
      const matrix = /matrix\(([^)]+)\)/.exec(String(ribbon.transform));
      const shear = matrix ? parseFloat(matrix[1].split(',')[1]) : NaN;
      if (!Number.isFinite(shear) || Math.abs(shear - 0.7071) > 0.02) {
        errors.push('未执行绑带没有斜着展示：' + ribbon.transform);
      }
      if (ribbon.cardOverflow !== 'hidden') {
        errors.push('卡片没有裁掉斜绑带探出的两头：' + ribbon.cardOverflow);
      }
      if (ribbon.clipped <= 4) errors.push('斜绑带没有斜穿卡片边角：' + ribbon.clipped);
      if (ribbon.sideHidden !== true) errors.push('到点未完成的计划右侧不应再显示计时');
      if (ribbon.titlePadding < 30) errors.push('未执行计划名没有给斜绑带留出位置：' + ribbon.titlePadding);
      if (ribbon.noteClear !== true) errors.push('未执行计划的说明文字没有给斜绑带让出位置');
      if (ribbon.actionsOnTop !== true) errors.push('悬停操作条没有压在上层，会被斜绑带遮住');
    }
    if (initial.ribbons.slice(1).some((item) => item && item.visible)) {
      errors.push('未到点的计划不应显示“未执行”斜绑带');
    }
    if (initial.overflows.some((gap) => gap > 1)) {
      errors.push('计划条内容横向溢出：' + initial.overflows.join(','));
    }
    const layout = initial.layout || {};
    if (!layout.listHeight || layout.listHeight < 220) {
      errors.push('计划区域高度异常：' + layout.listHeight);
    }
    if (layout.listTop <= layout.titlebarBottom || layout.listTop - layout.titlebarBottom > 60) {
      errors.push('计划凹槽与顶部工具条的间距异常：' + (layout.listTop - layout.titlebarBottom));
    }
    if (layout.footerTop < layout.listBottom - 1) {
      errors.push(
        '底部新建计划行压住了计划区域：footerTop=' + layout.footerTop + ' listBottom=' + layout.listBottom
      );
    }
    if (layout.footerTop > layout.panelBottom) {
      errors.push('底部新建计划行超出面板：' + layout.footerTop + ' > ' + layout.panelBottom);
    }
    if (layout.titleRight > layout.sideLeft + 1) {
      errors.push('计划标题与倒计时重叠：titleRight=' + layout.titleRight + ' sideLeft=' + layout.sideLeft);
    }
    const listStyle = initial.listStyle || {};
    if (listStyle.background !== 'rgba(0, 0, 0, 0)' || listStyle.image !== 'none') {
      errors.push('计划区不应再加内框底色：' + listStyle.background + ' / ' + listStyle.image);
    }
    if (String(listStyle.shadow) !== 'none') {
      errors.push('计划区不应再加内框阴影：' + listStyle.shadow);
    }
    if (listStyle.radius !== '0px') {
      errors.push('计划区不应再有圆角内框：' + listStyle.radius);
    }
    // 启动状态：面板贴住屏幕右侧并常驻显示 + 始终置顶
    const shell = await win.webContents.executeJavaScript(`(() => ({
      panelVisible: getComputedStyle(document.querySelector('#panel')).display !== 'none',
      actions: Array.from(document.querySelectorAll('.titlebar-actions [data-action]')).map((el) => el.dataset.action),
      actionTitles: Array.from(document.querySelectorAll('.titlebar-actions [data-action]')).reduce((map, el) => {
        map[el.dataset.action] = el.getAttribute('title') || '';
        return map;
      }, {}),
      hasPin: Boolean(document.querySelector('.titlebar-actions [data-action="pin"]')),
      hasTab: Boolean(document.querySelector('#collapsedTab')),
      headerBg: getComputedStyle(document.querySelector('#titlebar')).backgroundColor,
      toolbarBg: getComputedStyle(document.querySelector('.toolbar')).backgroundColor,
      footerBg: getComputedStyle(document.querySelector('.footer')).backgroundColor,
      titleColor: getComputedStyle(document.querySelector('.brand-text h1')).color,
      hasSubtitle: Boolean(document.querySelector('#subtitle')),
      hasFooterInfo: Boolean(document.querySelector('#footerInfo')),
      hasHeaderDot: Boolean(document.querySelector('.header-dot')),
      hasBrandLogo: (() => {
        const img = document.querySelector('#titlebar .logo img');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()
    }))()`);
    const bootBounds = win.getBounds();
    const bootArea = displayFor(bootBounds).workArea;
    if (!win.isVisible()) errors.push('启动后面板没有显示');
    if (!win.isAlwaysOnTop()) errors.push('启动后面板没有常驻置顶');
    if (!shell.panelVisible) errors.push('启动后面板不可见');
    if (Math.abs(bootBounds.x + bootBounds.width - (bootArea.x + bootArea.width)) > 1) {
      errors.push('启动时面板没有贴住屏幕右侧：x=' + bootBounds.x);
    }
    if (shell.actions.join(',') !== 'settings,close') {
      errors.push('右上角应只保留设置与 X，实际：' + shell.actions.join(','));
    }
    if (!String(shell.actionTitles.close || '').includes('关闭')) {
      errors.push('右上角 X 的提示文案应说明「关闭面板」：' + shell.actionTitles.close);
    }
    if (shell.hasPin) errors.push('右上角仍保留置顶按钮');
    if (shell.hasTab) errors.push('仍保留边缘竖条标签（应已移除）');
    const opaqueBg = (value) => /^rgb\(\d+, \d+, \d+\)$/.test(String(value));
    if (!opaqueBg(shell.headerBg) || !opaqueBg(shell.toolbarBg) || !opaqueBg(shell.footerBg)) {
      errors.push('页头页脚仍在用半透明底色：' + [shell.headerBg, shell.toolbarBg, shell.footerBg].join(' | '));
    }
    const opaqueFg = (value) => opaqueBg(value) || /^#/.test(String(value));
    if (!opaqueFg(shell.titleColor)) errors.push('全局文字颜色仍带透明度：' + shell.titleColor);
    if (shell.hasSubtitle) errors.push('页眉仍然保留了「下一项 · …」这行文案');
    if (shell.hasFooterInfo) errors.push('页脚仍然保留了「N 项进行中」这行文案');
    if (shell.hasHeaderDot) errors.push('页眉仍然保留了时效圆点（随文案一起应已移除）');
    if (!shell.hasBrandLogo) errors.push('页头 logo 图片没有加载出来（src/renderer/logo.png 缺失或路径不对）');

    // 已完成视图：绿色计划条 + 计划名称删除线；只留恢复 / 删除，清空按钮只在这个视图出现
    const doneState = await win.webContents.executeJavaScript(`(async () => {
      const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      document.querySelector('#viewTabs button[data-view="done"]').click();
      await tick(120);
      const card = document.querySelector('#list .card');
      const title = card ? card.querySelector('.card-title') : null;
      const clearBtn = document.querySelector('#btnClearDone');
      const info = {
        count: document.querySelectorAll('#list .card').length,
        classes: card ? card.className : '',
        fill: card ? getComputedStyle(card).backgroundColor : '',
        lineThrough: title ? getComputedStyle(title).textDecorationLine : '',
        actions: card
          ? Array.from(card.querySelectorAll('.card-actions [data-action]')).map((el) => el.dataset.action)
          : [],
        clear: {
          visible: clearBtn ? !clearBtn.hidden : false,
          text: clearBtn ? clearBtn.textContent.trim() : '',
          confirming: clearBtn ? clearBtn.classList.contains('confirming') : false,
          // 位置与样式：在页脚里、排在「新建计划」前面，两者同一颗胶囊
          inFooter: clearBtn ? Boolean(clearBtn.closest('.footer')) : false,
          beforeAdd: (() => {
            const addBtn = document.querySelector('#btnQuickAdd');
            if (!clearBtn || !addBtn) return false;
            return Boolean(clearBtn.compareDocumentPosition(addBtn) & Node.DOCUMENT_POSITION_FOLLOWING);
          })(),
          primary: clearBtn ? clearBtn.classList.contains('primary-btn') : false,
          fill: clearBtn ? getComputedStyle(clearBtn).backgroundImage : '',
          addFill: (() => {
            const addBtn = document.querySelector('#btnQuickAdd');
            return addBtn ? getComputedStyle(addBtn).backgroundImage : '';
          })(),
          addText: (() => {
            const addBtn = document.querySelector('#btnQuickAdd');
            return addBtn ? addBtn.textContent.replace(/\\s+/g, ' ').trim() : '';
          })(),
          label: (() => {
            const label = document.querySelector('#btnClearDoneLabel');
            return label ? label.textContent.trim() : '';
          })(),
          display: clearBtn ? getComputedStyle(clearBtn).display : ''
        }
      };
      document.querySelector('#viewTabs button[data-view="active"]').click();
      await tick(120);
      info.clearHiddenInActive = document.querySelector('#btnClearDone').hidden;
      info.clearDisplayInActive = getComputedStyle(document.querySelector('#btnClearDone')).display;
      return info;
    })()`);
    if (doneState.count !== 1) errors.push('已完成视图数量不正确：' + doneState.count);
    if (!doneState.classes.includes('sev-done')) errors.push('已完成的计划未标记为 sev-done：' + doneState.classes);
    if (!doneState.fill || doneState.fill === 'rgba(0, 0, 0, 0)') {
      errors.push('已完成的计划条没有绿色填充：' + doneState.fill);
    }
    if (!doneState.lineThrough.includes('line-through')) {
      errors.push('已完成的计划名称没有删除线：' + doneState.lineThrough);
    }
    if (doneState.actions.includes('edit')) errors.push('已完成的计划仍然提供编辑按钮（应已移除）');
    if (!doneState.actions.includes('restore')) errors.push('已完成的计划缺少「恢复」按钮：' + doneState.actions.join(','));
    if (!doneState.clear.visible) errors.push('已完成视图里没有「清空」按钮');
    if (doneState.clear.display === 'none') errors.push('已完成视图里的清空按钮被隐藏了（display: none）');
    if (doneState.clearDisplayInActive !== 'none') {
      errors.push('进行中视图里清空按钮仍然可见（display=' + doneState.clearDisplayInActive + '）');
    }
    if (doneState.clear.label !== '清空') errors.push('清空按钮文案应只有「清空」：' + doneState.clear.label);
    if (doneState.clear.text !== '清空') errors.push('清空按钮不应再带条数：' + doneState.clear.text);
    if (doneState.clear.confirming) errors.push('未点击前清空按钮不应是确认态');
    if (!doneState.clear.inFooter) errors.push('清空按钮没有放进页脚');
    if (!doneState.clear.beforeAdd) errors.push('清空按钮没有排在「新建计划」前面');
    if (!doneState.clear.primary) errors.push('清空按钮没有复用「新建计划」的胶囊样式');
    if (!String(doneState.clear.fill).includes('linear-gradient')) {
      errors.push('清空按钮不是实色胶囊：' + doneState.clear.fill);
    }
    if (doneState.clear.fill === doneState.clear.addFill) {
      errors.push('清空按钮应换成警示红，而不是和新建计划同色');
    }
    const clearRgb = /rgba?\((\d+), (\d+), (\d+)/.exec(String(doneState.clear.fill));
    if (!clearRgb || Number(clearRgb[1]) <= Number(clearRgb[2]) + 40) {
      errors.push('清空按钮不是清空惯用的红色系：' + doneState.clear.fill);
    }
    if (!doneState.clear.addText.includes('新建计划')) errors.push('页脚的新建按钮文案异常：' + doneState.clear.addText);
    if (!doneState.clearHiddenInActive) errors.push('进行中视图不应显示清空按钮');

    // 重复计划标记完成：本次写入「已完成」，系列顺延；恢复时覆盖回进行中的那条，不产生重复计划
    const repeatCycle = await win.webContents.executeJavaScript(`(async () => {
      const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const read = () => ({
        active: document.querySelector('#cntActive').textContent.trim(),
        done: document.querySelector('#cntDone').textContent.trim()
      });
      const metaOf = (id) => {
        const el = document.querySelector('#list .card[data-id="' + id + '"] .card-meta');
        return el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
      };
      const before = read();
      const metaBefore = metaOf('smoke-b');
      const completeBtn = document.querySelector('#list .card[data-id="smoke-b"] [data-action="complete"]');
      if (completeBtn) completeBtn.click();
      await tick(260);
      const afterComplete = read();
      const metaAfter = metaOf('smoke-b');

      document.querySelector('#viewTabs button[data-view="done"]').click();
      await tick(120);
      const records = Array.from(document.querySelectorAll('#list .card')).filter(
        (card) => card.dataset.id !== 'smoke-e'
      );
      const record = records[0] || null;
      const recordInfo = {
        count: records.length,
        title: record ? record.querySelector('.card-title').textContent.replace(/\\s+/g, ' ').trim() : '',
        hasEdit: record ? Boolean(record.querySelector('[data-action="edit"]')) : true
      };
      const restoreBtn = record ? record.querySelector('[data-action="restore"]') : null;
      if (restoreBtn) restoreBtn.click();
      await tick(280);
      const afterRestore = read();
      const sameTitles = Array.from(document.querySelectorAll('#list .card .card-title')).filter((el) =>
        el.textContent.includes('三天内')
      ).length;
      return {
        before,
        metaBefore,
        afterComplete,
        metaAfter,
        recordAxis: recordInfo,
        canRestore: Boolean(restoreBtn),
        afterRestore,
        sameTitles,
        viewAfterRestore: document.querySelector('#viewTabs button[data-view="active"]').getAttribute('aria-selected')
      };
    })()`);
    if (repeatCycle.before.active !== '5' || repeatCycle.before.done !== '1') {
      errors.push('重复计划测试前的计数不正确：' + JSON.stringify(repeatCycle.before));
    }
    if (!repeatCycle.canRestore) errors.push('重复计划的完成记录里没有「恢复」按钮');
    if (repeatCycle.afterComplete.active !== '5') {
      errors.push('重复计划标记完成后不应从进行中消失：' + repeatCycle.afterComplete.active);
    }
    if (repeatCycle.afterComplete.done !== '2') {
      errors.push('重复计划标记完成后应在已完成里留下一条记录：' + repeatCycle.afterComplete.done);
    }
    if (repeatCycle.metaBefore === repeatCycle.metaAfter) {
      errors.push('重复计划标记完成后没有顺延到下一次：' + repeatCycle.metaAfter);
    }
    if (repeatCycle.recordAxis.count !== 1) {
      errors.push('重复计划的完成记录数量应为 1，实际 ' + repeatCycle.recordAxis.count);
    }
    if (!repeatCycle.recordAxis.title.includes('三天内')) {
      errors.push('完成记录的名称不正确：' + repeatCycle.recordAxis.title);
    }
    if (repeatCycle.recordAxis.hasEdit) errors.push('完成记录里仍然可以编辑（应已取消）');
    if (repeatCycle.afterRestore.active !== '5' || repeatCycle.afterRestore.done !== '1') {
      errors.push('恢复完成记录后的计数不正确：' + JSON.stringify(repeatCycle.afterRestore));
    }
    if (repeatCycle.sameTitles !== 1) {
      errors.push('恢复后出现了重复计划（应覆盖回进行中的那条）：' + repeatCycle.sameTitles);
    }
    if (repeatCycle.viewAfterRestore !== 'true') errors.push('恢复后没有切回进行中视图');

    const afterAdd = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('#btnQuickAdd').click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const title = document.querySelector('#fTitle');
      title.value = '冒烟测试 · 新增计划';
      title.dispatchEvent(new Event('input', { bubbles: true }));

      const datePanel = document.querySelector('#datePicker');
      const timePanel = document.querySelector('#timePicker');
      const dateTrigger = document.querySelector('#btnPickDate');
      const timeTrigger = document.querySelector('#btnPickTime');

      // 编辑器表单：必填星号、「标为重要」、重复提醒 / 最多提醒与底部整段提示文案都已去掉
      const editorForm = {
        requiredMark: Boolean(document.querySelector('#editorForm .field-label em')),
        important: Boolean(document.querySelector('#fImportant')),
        importantRow: Boolean(document.querySelector('#editorForm .check-line')),
        repeatReminder: Boolean(
          document.querySelector('#fRemindEvery') || document.querySelector('#fRemindTimes')
        ),
        hint: Boolean(document.querySelector('#editorForm .editor-hint')),
        // 遮罩层必须和面板完全重合（同一 8px 外边距 + 20px 圆角），
        // 不然会在圆角面板外面露出一块直角矩形
        overlayFit: (() => {
          const overlay = document.querySelector('#editorOverlay');
          const panel = document.querySelector('#panel');
          if (!overlay || !panel) return null;
          const o = overlay.getBoundingClientRect();
          const p = panel.getBoundingClientRect();
          return {
            dx: Math.round(o.left - p.left),
            dy: Math.round(o.top - p.top),
            dw: Math.round(o.width - p.width),
            dh: Math.round(o.height - p.height),
            radius: parseFloat(getComputedStyle(overlay).borderTopLeftRadius),
            overflow: getComputedStyle(overlay).overflow,
            // 弹窗离窗口边缘的留白（遮罩 8px 外边距 + 遮罩自身内边距），
            // 应该还是原来的 14px，避免遮罩换个位置就把弹窗挤小
            modalGap: Math.round(document.querySelector('#editorForm').getBoundingClientRect().left)
          };
        })()
      };

      // 提前提醒改成「数量 + 单位」，还有「每年」；标签后面挂着「按执行时间」小按钮
      document.querySelector('#fRemindValue').value = '2';
      document.querySelector('#fRemindUnit').value = '10080';
      document.querySelector('#fRepeat').value = 'yearly';

      const onTimeButton = document.querySelector('#btnRemindOnTime');
      if (onTimeButton) onTimeButton.click();
      const onTimeChip = {
        exists: Boolean(onTimeButton),
        insideLabel: Boolean(document.querySelector('.remind-field .field-label #btnRemindOnTime')),
        text: onTimeButton ? onTimeButton.textContent.trim() : '',
        value: document.querySelector('#fRemindValue').value,
        selectedUnit: document.querySelector('#fRemindUnit').value,
        pressed: onTimeButton ? onTimeButton.getAttribute('aria-pressed') : '',
        on: onTimeButton ? onTimeButton.classList.contains('is-on') : false
      };

      const remindForm = {
        hasValue: Boolean(document.querySelector('#fRemindValue')),
        legacySelect: Boolean(document.querySelector('#fRemind')),
        onTime: onTimeChip,
        units: Array.from(document.querySelectorAll('#fRemindUnit option')).map((option) => option.value + ':' + option.textContent.trim()),
        repeats: Array.from(document.querySelectorAll('#fRepeat option')).map((option) => option.value)
      };

      // 复原成「提前 2 周」再保存，顺便验证改掉 0 之后高亮会自动取消
      document.querySelector('#fRemindValue').value = '2';
      document.querySelector('#fRemindValue').dispatchEvent(new Event('input', { bubbles: true }));
      onTimeChip.resetPressed = onTimeButton ? onTimeButton.getAttribute('aria-pressed') : '';

      dateTrigger.click();
      await new Promise((resolve) => setTimeout(resolve, 150));

      const selectedCell = document.querySelector('#datePicker .cal-day.is-selected');
      const dateOpen = {
        dateVisible: !datePanel.hidden,
        timeHidden: timePanel.hidden,
        expanded: dateTrigger.getAttribute('aria-expanded'),
        timeExpanded: timeTrigger.getAttribute('aria-expanded'),
        cells: document.querySelectorAll('#datePicker .cal-day').length,
        week: Array.from(document.querySelectorAll('#datePicker .cal-week span')).map((el) => el.textContent.trim()).join(''),
        selected: document.querySelectorAll('#datePicker .cal-day.is-selected').length,
        todayMarked: document.querySelectorAll('#datePicker .cal-day.is-today').length,
        hourWheels: document.querySelectorAll('#datePicker [data-wheel-hour]').length,
        selectedFill: selectedCell ? getComputedStyle(selectedCell).backgroundImage : '',
        frame: (() => {
          const style = getComputedStyle(datePanel);
          return { border: style.borderTopWidth, shadow: style.boxShadow };
        })(),
        nativeInputs: document.querySelectorAll('#editorForm input[type="date"], #editorForm input[type="time"]').length,
        box: (() => {
          const rect = datePanel.getBoundingClientRect();
          return { width: Math.round(rect.width), height: Math.round(rect.height) };
        })()
      };

      const target = new Date(Date.now() + 4 * 60 * 60 * 1000);
      const two = (value) => String(value).padStart(2, '0');
      const cellTs = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
      const cell = document.querySelector('#datePicker .cal-day[data-day="' + cellTs + '"]');
      if (cell) cell.click();
      await new Promise((resolve) => setTimeout(resolve, 80));

      const expectHour = target.getHours();
      const expectMinute = Math.floor(target.getMinutes() / 5) * 5;
      const expectDue = new Date(cellTs);
      expectDue.setHours(expectHour, expectMinute, 0, 0);

      const afterDay = {
        open: !datePanel.hidden,
        timeClosed: timePanel.hidden,
        dateText: document.querySelector('#dueDateText').textContent.trim(),
        matches: document.querySelector('#dueDateText').textContent.includes(
          target.getMonth() + 1 + '月' + target.getDate() + '日'
        ),
        selected: document.querySelectorAll('#datePicker .cal-day.is-selected').length
      };

      // 时间面板：只显示时 / 分滚轮，日历同时收起
      timeTrigger.click();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const timeOpen = {
        timeVisible: !timePanel.hidden,
        dateHidden: datePanel.hidden,
        hours: document.querySelectorAll('#timePicker [data-wheel-hour]').length,
        minutes: document.querySelectorAll('#timePicker [data-wheel-minute]').length,
        timeActive: timeTrigger.classList.contains('is-open'),
        dateActive: dateTrigger.classList.contains('is-open'),
        activeHour: (() => {
          const el = document.querySelector('#timePicker .wheel[data-wheel="hour"] .wheel-item.is-active');
          return el ? el.textContent.trim() : '';
        })()
      };

      document.querySelector('#timePicker [data-wheel-hour="' + expectHour + '"]').click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const afterHour = {
        open: !timePanel.hidden,
        timeText: document.querySelector('#dueTimeText').textContent.trim()
      };

      document.querySelector('#timePicker [data-wheel-minute="' + expectMinute + '"]').click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const afterMinute = {
        closed: timePanel.hidden && datePanel.hidden,
        expanded: timeTrigger.getAttribute('aria-expanded'),
        triggerOpen: timeTrigger.classList.contains('is-open'),
        timeText: document.querySelector('#dueTimeText').textContent.trim(),
        relative: document.querySelector('#dueRelative').textContent.trim()
      };

      timeTrigger.click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const timeSide = {
        open: !timePanel.hidden,
        dateHidden: datePanel.hidden,
        // 「完成」按钮已移除，日期面板底部整块提示行也不再保留
        doneButtons: document.querySelectorAll('#editorForm [data-pick="done"]').length,
        dateFoot: document.querySelectorAll('#datePicker .due-panel-foot').length
      };
      // 直接点分钟：写入并收起，不需要再点「完成」
      document.querySelector('#timePicker [data-wheel-minute="' + expectMinute + '"]').click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      const afterDone = {
        closed: timePanel.hidden && datePanel.hidden,
        timeOpen: timeTrigger.classList.contains('is-open'),
        expanded: timeTrigger.getAttribute('aria-expanded'),
        timeText: document.querySelector('#dueTimeText').textContent.trim(),
        hint: (() => {
          const el = document.querySelector('#timePicker .due-hint');
          return el ? el.textContent.trim() : '';
        })()
      };

      document.querySelector('#btnSave').click();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const newCard = Array.from(document.querySelectorAll('#list .card')).find((card) =>
        card.querySelector('.card-title').textContent.includes('新增计划')
      );
      return {
        count: document.querySelectorAll('#list .card').length,
        titles: Array.from(document.querySelectorAll('#list .card .card-title')).map((el) => el.textContent.trim()),
        activeCount: document.querySelector('#cntActive').textContent.trim(),
        reminderForm: remindForm,
        savedId: newCard ? newCard.dataset.id : '',
        savedTags: newCard ? Array.from(newCard.querySelectorAll('.tag')).map((el) => el.textContent.trim()) : [],
        savedWhen: newCard ? newCard.querySelector('.when').textContent.trim() : '',
        editorForm,
        dateOpen,
        timeOpen,
        afterDay,
        afterHour,
        afterMinute,
        timeSide,
        afterDone,
        expectDue: expectDue.getTime(),
        expectHour: two(expectHour),
        expectTime: two(expectHour) + ':' + two(expectMinute)
      };
    })()`);

    if (afterAdd.count !== 6) errors.push('新增后卡片数量应为 6，实际 ' + afterAdd.count);
    if (!afterAdd.titles.includes('冒烟测试 · 新增计划')) errors.push('新增的计划未出现在列表中');
    if (afterAdd.activeCount !== '6') errors.push('进行中计数不正确：' + afterAdd.activeCount);

    // 提前提醒改成「数量 + 单位」；「重复提醒 / 最多提醒」整块已移除
    const reminderForm = afterAdd.reminderForm || {};
    if (!reminderForm.hasValue || reminderForm.legacySelect) {
      errors.push('提前提醒应改成「数量 + 单位」两段式输入');
    }
    const expectedUnits = '1:分钟|60:小时|1440:天|10080:周|43200:个月|525600:年';
    if ((reminderForm.units || []).join('|') !== expectedUnits) {
      errors.push('提前提醒的单位不全：' + (reminderForm.units || []).join('|'));
    }
    if (!(reminderForm.repeats || []).includes('yearly')) errors.push('「重复」里没有「每年」');

    // 「按执行时间」小按钮：点一下把提前量填 0、按钮变成实心高亮；改成别的数自动取消高亮
    const onTimeChip = reminderForm.onTime || {};
    if (!onTimeChip.exists || !onTimeChip.insideLabel) {
      errors.push('「提前提醒」标签后面没有「按执行时间」小按钮');
    }
    if (onTimeChip.text !== '按执行时间') {
      errors.push('「按执行时间」按钮文案不对：' + onTimeChip.text);
    }
    if (onTimeChip.value !== '0' || onTimeChip.pressed !== 'true' || !onTimeChip.on) {
      errors.push(
        '点「按执行时间」没有把提前量填 0 并高亮：' +
          JSON.stringify({ value: onTimeChip.value, pressed: onTimeChip.pressed, on: onTimeChip.on })
      );
    }
    if (onTimeChip.selectedUnit !== '10080') {
      errors.push('点「按执行时间」不该改动单位：' + onTimeChip.selectedUnit);
    }
    if (onTimeChip.resetPressed !== 'false') {
      errors.push('改掉 0 之后「按执行时间」按钮应取消高亮：' + onTimeChip.resetPressed);
    }

    const savedNew = store.reminders.find((item) => item.id === afterAdd.savedId) || {};
    if (savedNew.remindBeforeMin !== 20160) {
      errors.push('提前 2 周没有换算成 20160 分钟：' + savedNew.remindBeforeMin);
    }
    if (savedNew.repeat !== 'yearly') errors.push('每年重复没有保存：' + savedNew.repeat);
    if (savedNew.notifiedFor !== null || savedNew.overdueAlerted !== false) {
      errors.push(
        '新计划的提醒进度应为空：' + JSON.stringify({ notifiedFor: savedNew.notifiedFor, overdue: savedNew.overdueAlerted })
      );
    }
    if ('remindEveryMin' in savedNew || 'remindMaxTimes' in savedNew || 'alertCount' in savedNew) {
      errors.push('「重复提醒 / 最多提醒」的字段还没有从数据里去掉：' + Object.keys(savedNew).join(','));
    }
    const savedTags = afterAdd.savedTags || [];
    // 卡片上不再显示提前提醒（提前量只留在编辑器与数据里）
    if (savedTags.some((tag) => tag.startsWith('提前'))) {
      errors.push('卡片上不该再显示提前提醒：' + savedTags.join(' / '));
    }
    if (!savedTags.includes('每年')) errors.push('卡片上没有「每年」标签：' + savedTags.join(' / '));
    if (savedTags.some((tag) => /×|每\s*\d+\s*分钟\s*×/.test(tag))) {
      errors.push('卡片上仍有「重复提醒」标签：' + savedTags.join(' / '));
    }
    // 卡片上的执行时间必须带年份：2026年12月5日 周六 17:00
    if (!/^\d{4}年\d{1,2}月\d{1,2}日 周[日一二三四五六] \d{2}:\d{2}$/.test(afterAdd.savedWhen || '')) {
      errors.push('卡片上的日期没带年份：' + afterAdd.savedWhen);
    }

    // 提醒时机：保存 / 编辑 / 标记完成都不会立刻弹提醒；
    // 提前提醒响过之后，执行时间还没标记完成就再提醒一次（未执行提醒），之后彻底停止
    const probeNow = Date.now();
    const probe = {
      // 10 分钟后到点、提前 30 分钟：提前时刻已经过去
      dueAt: probeNow + 10 * 60000,
      remindBeforeMin: 30,
      notifiedFor: null,
      overdueAlerted: false
    };
    const lateLead = nextAlertAt(probe, probeNow, false);
    if (lateLead !== probe.dueAt) {
      errors.push('提前时刻已过时应等到执行时间再提醒，实际 ' + Math.round((lateLead - probeNow) / 60000) + ' 分钟后');
    }
    const leadCatchUp = nextAlertAt(probe, probeNow, true);
    if (leadCatchUp == null || leadCatchUp - probeNow > 5000) {
      errors.push('启动时应补发 24 小时内错过的提前提醒：' + leadCatchUp);
    }
    // 休眠唤醒：睡着的这几个小时里错过的那次提醒要马上补（等同启动补发），
    // 但普通保存 / 编辑仍然只等到执行时间
    const sleptLead = { ...probe, dueAt: probeNow + 5 * 60 * 60000, remindBeforeMin: 8 * 60 };
    if (nextAlertAt(sleptLead, probeNow, false) !== sleptLead.dueAt) {
      errors.push('唤醒后的普通重排不应立刻弹提醒');
    }
    const sleptCatchUp = nextAlertAt(sleptLead, probeNow, true);
    if (sleptCatchUp == null || sleptCatchUp - probeNow > 5000) {
      errors.push('休眠唤醒后应立即补发睡梦中错过的提醒：' + sleptCatchUp);
    }
    const futureLead = { ...probe, dueAt: probeNow + 3 * DAY };
    if (nextAlertAt(futureLead, probeNow, false) !== futureLead.dueAt - 30 * 60000) {
      errors.push('提前时刻还没到时应按提前量提醒');
    }
    // 被截断的定时器会提前把“已提醒”写进数据：还早于提前时刻的脏数据要按没提醒处理
    const dirtyLead = { ...futureLead, notifiedFor: futureLead.dueAt };
    if (nextAlertAt(dirtyLead, probeNow, false) !== dirtyLead.dueAt - 30 * 60000) {
      errors.push('提前时刻还没到却记着“已提醒”的脏数据没有重新排提前提醒');
    }
    // 提前提醒已经响过：执行时间还没到 → 正好在执行时间再提醒一次
    const leadSent = { ...probe, notifiedFor: probe.dueAt };
    if (nextAlertAt(leadSent, probeNow, false) !== probe.dueAt) {
      errors.push('提前提醒响过后应在执行时间再提醒一次');
    }
    // 到点提醒也响过了 → 不再有任何后续提醒（没有「重复提醒」了）
    const dueSent = { ...leadSent, overdueAlerted: true };
    if (nextAlertAt(dueSent, probeNow, false) !== null) {
      errors.push('到点提醒响过之后仍在继续提醒');
    }
    // 没设提前量：提前提醒和执行时间重合，只提醒一次
    const onTime = { ...probe, remindBeforeMin: 0 };
    if (nextAlertAt(onTime, probeNow, false) !== onTime.dueAt) {
      errors.push('没设提前量时应在执行时间提醒一次');
    }
    if (nextAlertAt({ ...onTime, notifiedFor: onTime.dueAt, overdueAlerted: true }, probeNow, false) !== null) {
      errors.push('准时提醒响过之后又排了一次提醒');
    }
    // 到点后错过的「未执行」提醒：启动 / 唤醒时 24 小时内补一次，更早的不再补
    const overdueDue = probeNow - 10 * 60000;
    // 提前提醒已经响过（notifiedFor 记的就是执行时间），只剩「未执行」这一次
    const overdueProbe = { ...probe, dueAt: overdueDue, notifiedFor: overdueDue };
    if (nextAlertAt(overdueProbe, probeNow, false) !== null) {
      errors.push('保存 / 编辑不应立刻补发到点提醒');
    }
    const overdueCatchUp = nextAlertAt(overdueProbe, probeNow, true);
    if (overdueCatchUp == null || overdueCatchUp - probeNow > 5000) {
      errors.push('启动时应补发 24 小时内错过的「未执行」提醒：' + overdueCatchUp);
    }
    const tooLateOverdue = probeNow - 2 * DAY;
    if (
      nextAlertAt({ ...overdueProbe, dueAt: tooLateOverdue, notifiedFor: tooLateOverdue }, probeNow, true) !== null
    ) {
      errors.push('超过 24 小时的「未执行」提醒不应再补发');
    }

    // 定时器上限：一年 / 百天后才到点的计划不能被 Node 截成 1ms 立刻触发（否则会无限提醒）
    if (timerSlice(2 * DAY) !== 2 * DAY) errors.push('两天内的等待不应被拆段');
    if (timerSlice(100 * DAY) !== MAX_TIMER_DELAY) errors.push('超长等待没有按定时器上限拆分');
    if (timerSlice(MAX_TIMER_DELAY + 1) !== MAX_TIMER_DELAY) errors.push('刚好越过定时器上限的等待没有拆分');
    // 滑动动画的坐标必须落在起终点之间且是整数：小数 / NaN / 上千亿会让 setPosition 抛
    // “conversion failure”，从定时器里抛出就把主进程弹成 JS 错误框
    const animFrom = { x: 1572, y: 86 };
    const animTo = { x: 1902, y: 700 };
    const animStart = animationFrame(animFrom, animTo, 0);
    if (animStart.x !== 1572 || animStart.y !== 86) {
      errors.push('动画起点坐标不对：' + JSON.stringify(animStart));
    }
    const animEnd = animationFrame(animFrom, animTo, 1);
    if (animEnd.x !== 1902 || animEnd.y !== 700) {
      errors.push('动画终点坐标不对：' + JSON.stringify(animEnd));
    }
    for (const progress of [-1e9, -0.4, NaN, 1.7, Infinity, undefined]) {
      const point = animationFrame(animFrom, animTo, progress);
      const bad =
        !Number.isInteger(point.x) ||
        !Number.isInteger(point.y) ||
        point.x < Math.min(animFrom.x, animTo.x) ||
        point.x > Math.max(animFrom.x, animTo.x) ||
        point.y < Math.min(animFrom.y, animTo.y) ||
        point.y > Math.max(animFrom.y, animTo.y);
      if (bad) {
        errors.push('动画进度 ' + String(progress) + ' 算出了会让 setPosition 抛错的坐标：' + JSON.stringify(point));
      }
    }
    const dirtyPoint = animationFrame({ x: '1572', y: 86.4 }, { x: '1902', y: undefined }, 1);
    if (dirtyPoint.x !== 1902 || dirtyPoint.y !== 86) {
      errors.push('动画脏坐标没有归一成整数：' + JSON.stringify(dirtyPoint));
    }
    // Math.round(-0.004) 会得到 -0，而 Electron 的 int32 转换不接受 -0（会抛 conversion failure），
    // 上边缘缩进（y 从 0 滑到 -550）第一帧正好踩到这一点
    const negativeZero = toInt(-0.4, 0);
    if (Object.is(negativeZero, -0) || negativeZero !== 0) {
      errors.push('toInt 没有把 -0 归一成 +0：' + String(negativeZero));
    }
    const fromZero = animationFrame({ x: 80, y: 0 }, { x: 80, y: -550 }, 0.0001);
    if (Object.is(fromZero.y, -0) || !Number.isInteger(fromZero.y)) {
      errors.push('从 y=0 往上滑的第一帧算出了 -0（setPosition 会抛错）：' + String(fromZero.y));
    }
    const toZero = animationFrame({ x: 80, y: -550 }, { x: 80, y: 0 }, 0.9999);
    if (Object.is(toZero.y, -0) || !Number.isInteger(toZero.y)) {
      errors.push('滑回 y=0 的最后一帧算出了 -0：' + String(toZero.y));
    }
    // 提前回调（定时器被截断 / 系统时间回拨）既不能弹提醒，也不能写入提醒进度
    const farProbeId = 'smoke-far-future';
    const farDueAt = Date.now() + 100 * DAY;
    const hadAlertBefore = Boolean(alertState);
    store.reminders.push({
      id: farProbeId,
      title: '冒烟测试 · 100 天后到点',
      dueAt: farDueAt,
      remindBeforeMin: 30,
      repeat: 'none',
      done: false,
      createdAt: Date.now()
    });
    fireNotification(farProbeId, farDueAt);
    const farProbe = store.reminders.find((item) => item.id === farProbeId) || {};
    if (farProbe.notifiedFor != null || farProbe.overdueAlerted) {
      errors.push(
        '没到提醒时刻就写进了提醒进度（会无限提醒）：' +
          JSON.stringify({ notifiedFor: farProbe.notifiedFor, overdueAlerted: farProbe.overdueAlerted })
      );
    }
    if (!hadAlertBefore && alertState) errors.push('没到提醒时刻就弹了提醒框（会无限提醒）');
    store.reminders = store.reminders.filter((item) => item.id !== farProbeId);

    // 每年重复：顺延一年（2 月 29 日遇到平年落到 2 月 28 日）
    const yearlyNext = await win.webContents.executeJavaScript(`(() => {
      const stamp = (date) =>
        date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      return {
        leap: stamp(new Date(nextOccurrence(new Date(2024, 1, 29, 9, 30).getTime(), 'yearly'))),
        plain: stamp(new Date(nextOccurrence(new Date(2025, 5, 18, 9, 30).getTime(), 'yearly'))),
        label: repeatLabel('yearly')
      };
    })()`);
    if (yearlyNext.leap !== '2025-02-28') errors.push('每年重复的闰日顺延不正确：' + yearlyNext.leap);
    if (yearlyNext.plain !== '2026-06-18') errors.push('每年重复的顺延不正确：' + yearlyNext.plain);
    if (yearlyNext.label !== '每年') errors.push('每年重复的标签不正确：' + yearlyNext.label);

    // 编辑器表单：必填星号、「标为重要」、重复提醒 / 最多提醒与底部整段提示文案都已去掉
    const editorForm = afterAdd.editorForm || {};
    if (editorForm.requiredMark) errors.push('计划标题后面仍然有必填星号（应已移除）');
    if (editorForm.important || editorForm.importantRow) {
      errors.push('编辑器里仍然有「标为重要」选项（应已移除）');
    }
    if (editorForm.repeatReminder) errors.push('编辑器里仍有「重复提醒 / 最多提醒」');
    if (editorForm.hint) errors.push('编辑器里仍有底部整段提示文案（应已移除）');

    // 弹窗遮罩与面板重合：不能在圆角面板外面露出直角矩形
    const overlayFit = editorForm.overlayFit;
    if (!overlayFit) {
      errors.push('找不到编辑器遮罩层，无法核对遮罩范围');
    } else {
      if (Math.abs(overlayFit.dx) > 1 || Math.abs(overlayFit.dy) > 1 || Math.abs(overlayFit.dw) > 1 || Math.abs(overlayFit.dh) > 1) {
        errors.push('弹窗遮罩没有和面板对齐（会露出外层直角矩形）：' + JSON.stringify(overlayFit));
      }
      if (!(overlayFit.radius >= 16)) errors.push('弹窗遮罩没有跟随面板圆角：' + overlayFit.radius);
      if (overlayFit.overflow !== 'hidden') errors.push('弹窗遮罩没有裁掉溢出内容：' + overlayFit.overflow);
      if (overlayFit.modalGap !== 14) {
        errors.push('弹窗离窗口边缘的留白被改掉了（应为 14px）：' + overlayFit.modalGap);
      }
    }

    // 日期面板：只有日历，选中日期后仍停在日期面板
    const dateOpen = afterAdd.dateOpen || {};
    if (!dateOpen.dateVisible) errors.push('点执行日期后没有展开日期面板');
    if (!dateOpen.timeHidden) errors.push('展开日期面板时时间面板不应同时展开');
    if (dateOpen.expanded !== 'true' || dateOpen.timeExpanded !== 'false') {
      errors.push('日期面板展开后按钮 aria-expanded 状态不正确');
    }
    if (dateOpen.cells !== 42) errors.push('日历应为 6×7 = 42 个日期格，实际 ' + dateOpen.cells);
    if (dateOpen.week !== '一二三四五六日') errors.push('日历星期标题不正确：' + dateOpen.week);
    if (dateOpen.selected !== 1) errors.push('日历应只有一个选中日期，实际 ' + dateOpen.selected);
    if (dateOpen.todayMarked !== 1) errors.push('日历没有标记今天：' + dateOpen.todayMarked);
    if (dateOpen.hourWheels !== 0) errors.push('日期面板里不应再混进时间滚轮：' + dateOpen.hourWheels);
    if (!String(dateOpen.selectedFill).includes('gradient')) {
      errors.push('选中日期没有渐变底色：' + dateOpen.selectedFill);
    }
    if (dateOpen.nativeInputs !== 0) errors.push('表单里仍残留原生 date/time 输入框：' + dateOpen.nativeInputs);
    if (!dateOpen.box || dateOpen.box.width < 220) {
      errors.push('日期面板宽度异常：' + JSON.stringify(dateOpen.box));
    }
    if (!dateOpen.frame || dateOpen.frame.border !== '0px' || dateOpen.frame.shadow !== 'none') {
      errors.push('选择器外面仍然多套了一层框：' + JSON.stringify(dateOpen.frame));
    }

    const afterDay = afterAdd.afterDay || {};
    if (afterDay.open) errors.push('点日期后面板应立即收起（点日期即完成）');
    if (!afterDay.timeClosed) errors.push('选中日期时不应把时间面板一起打开');
    if (!afterDay.matches) errors.push('选中的日期没有写回按钮：' + afterDay.dateText);
    if (afterDay.selected !== 1) errors.push('换日期后选中态不唯一：' + afterDay.selected);

    // 时间面板：只有时 / 分滚轮，展开时日历收起
    const timeOpen = afterAdd.timeOpen || {};
    if (!timeOpen.timeVisible) errors.push('点执行时间后没有展开时间面板');
    if (!timeOpen.dateHidden) errors.push('展开时间面板时日期面板没有收起');
    if (timeOpen.hours !== 24) errors.push('小时滚轮应为 24 项，实际 ' + timeOpen.hours);
    if (timeOpen.minutes !== 12) errors.push('分钟滚轮应为 12 项（5 分钟一档），实际 ' + timeOpen.minutes);
    if (!timeOpen.timeActive || timeOpen.dateActive) {
      errors.push('时间面板展开时按钮高亮状态不正确');
    }
    if (!/^\d{2}$/.test(timeOpen.activeHour)) errors.push('小时滚轮没有高亮当前选择：' + timeOpen.activeHour);

    const afterHour = afterAdd.afterHour || {};
    if (!afterHour.open) errors.push('点小时后时间面板不应收起，还要继续挑分钟');
    if (String(afterHour.timeText).split(':')[0] !== afterAdd.expectHour) {
      errors.push('点小时后小时没有写回按钮：' + afterHour.timeText);
    }

    const afterMinute = afterAdd.afterMinute || {};
    if (!afterMinute.closed) errors.push('选完时间后两个面板都没有立即收起');
    if (afterMinute.expanded !== 'false') errors.push('收起后按钮未复位 aria-expanded');
    if (afterMinute.triggerOpen) errors.push('收起后按钮仍保持展开态');
    if (afterMinute.timeText !== afterAdd.expectTime) {
      errors.push('选完时间后没有直接写回：' + afterMinute.timeText + ' ≠ ' + afterAdd.expectTime);
    }
    if (!afterMinute.relative) errors.push('执行时间旁没有显示剩余时间提示');

    const timeSide = afterAdd.timeSide || {};
    if (!timeSide.open) errors.push('点执行时间后没有展开时间面板');
    if (!timeSide.dateHidden) errors.push('只展开时间面板时日历不应同时露出来');
    if (timeSide.doneButtons !== 0) errors.push('日期 / 时间面板里仍然有「完成」按钮：' + timeSide.doneButtons);
    if (timeSide.dateFoot !== 0) errors.push('日期面板底部仍然保留「点日期…」提示行（应已移除）');

    const afterDone = afterAdd.afterDone || {};
    if (!afterDone.closed) errors.push('点分钟后面板没有收起');
    if (afterDone.timeOpen) errors.push('点分钟后时间按钮仍保持展开态');
    if (afterDone.expanded !== 'false') errors.push('点分钟后未复位 aria-expanded');
    if (afterDone.timeText !== afterAdd.expectTime) errors.push('点分钟不应改变已选时间：' + afterDone.timeText);
    if (!afterDone.hint || !afterDone.hint.includes('收起')) {
      errors.push('时间面板没有写明「点分钟即写入并收起」：' + afterDone.hint);
    }

    const persisted = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
    const addedItem = persisted.reminders.find((item) => item.title === '冒烟测试 · 新增计划');
    if (!addedItem) {
      errors.push('新增的计划未写入磁盘');
    } else if (addedItem.dueAt !== afterAdd.expectDue) {
      errors.push('选择器写回的执行时间与保存结果不一致：' + addedItem.dueAt + ' ≠ ' + afterAdd.expectDue);
    }

    // 右上角 X：关掉面板、只留状态栏（托盘）图标；不再自动缩进成边缘条
    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('.titlebar-actions [data-action="close"]').click(); return true; })()`
    );
    await wait(600);
    const closedByX = await win.webContents.executeJavaScript(`(() => ({
      inset: document.body.classList.contains('is-inset'),
      panelHidden: getComputedStyle(document.querySelector('#panel')).display === 'none',
      handleVisible: getComputedStyle(document.querySelector('#insetHandle')).display !== 'none'
    }))()`);
    if (win.isVisible()) errors.push('点右上角 X 后面板没有关掉（应隐藏到状态栏）');
    if (closedByX.inset || closedByX.panelHidden) errors.push('点右上角 X 不应把面板缩进成边缘条');
    if (closedByX.handleVisible) errors.push('点右上角 X 后不应出现边缘窄条');
    if (insetting) errors.push('点右上角 X 后不应进入缩进状态');
    if (trayBlinkTimer) errors.push('没有提醒时点 X 关掉面板不应让状态栏图标闪烁');

    // 状态栏图标重新打开：面板原位完整出现（没有被留在屏外）
    revealWindow();
    await wait(480);
    const reopened = await win.webContents.executeJavaScript(`(() => ({
      inset: document.body.classList.contains('is-inset'),
      panelVisible: getComputedStyle(document.querySelector('#panel')).display !== 'none'
    }))()`);
    if (!win.isVisible()) errors.push('关掉面板后无法重新打开');
    if (reopened.inset || !reopened.panelVisible) errors.push('重新打开后面板状态异常');
    if (win.getBounds().x + win.getBounds().width > bootArea.x + bootArea.width + 1) {
      errors.push('重新打开后面板位置不正确：x=' + win.getBounds().x);
    }

    // 展开状态下把面板拖离屏边：鼠标离开也不会自动缩进（只有拖到屏边才缩进）
    const edgeBase = win.getBounds();
    const { workArea } = displayFor(edgeBase);
    dragTo({
      x: workArea.x + 60,
      y: workArea.y + 80,
      width: edgeBase.width,
      height: edgeBase.height
    });
    await wait(900);
    watchPointer({ x: workArea.x + 40, y: workArea.y + 40 });
    await wait(700);
    if (insetting) errors.push('面板展开时鼠标离开不应自动缩进（只有拖到屏边才缩进）');

    // 把面板拖到屏幕右边缘并松手 → 吸附贴边 + 自动缩进成边缘窄条
    dragTo({
      x: workArea.x + workArea.width - edgeBase.width,
      y: workArea.y + 80,
      width: edgeBase.width,
      height: edgeBase.height
    });
    await wait(1400);
    const insetInfo = await win.webContents.executeJavaScript(`(() => ({
      inset: document.body.classList.contains('is-inset'),
      handleVisible: getComputedStyle(document.querySelector('#insetHandle')).display !== 'none',
      panelHidden: getComputedStyle(document.querySelector('#panel')).display === 'none'
    }))()`);
    const insetBoundsNow = win.getBounds();
    if (insetBoundsNow.x !== workArea.x + workArea.width - INSET.reveal) {
      errors.push('贴边缩进后窗口未贴到屏幕边缘：x=' + insetBoundsNow.x);
    }
    if (!insetInfo.inset) errors.push('拖到屏边后界面未切换为边缘条');
    if (!insetInfo.handleVisible) errors.push('拖到屏边缩进后边缘条不可见');
    if (!insetInfo.panelHidden) errors.push('拖到屏边缩进后面板未隐藏');
    await shoot('shot-inset');

    // 鼠标移回边缘窄条 → 面板自动滑回
    watchPointer({
      x: workArea.x + workArea.width - 3,
      y: insetBoundsNow.y + Math.round(insetBoundsNow.height / 2)
    });
    await wait(INSET.restoreDelay + 620);
    const restoredBoundsNow = win.getBounds();
    const restoredInset = await win.webContents.executeJavaScript(
      `document.body.classList.contains('is-inset')`
    );
    if (restoredBoundsNow.x !== workArea.x + workArea.width - restoredBoundsNow.width) {
      errors.push('缩进恢复后窗口位置不正确：x=' + restoredBoundsNow.x);
    }
    if (restoredInset) errors.push('缩进恢复后仍处于缩进状态');

    // 这次展开是“鼠标碰窄条”触发的、期间也没有拖动面板：鼠标移开要自己缩回去
    watchPointer({ x: workArea.x + 40, y: workArea.y + 40 });
    await wait(INSET.hoverGrace);
    // 真实运行时每 160ms 轮询一次，这里补一次，避开刚展开的宽限期
    watchPointer({ x: workArea.x + 40, y: workArea.y + 40 });
    await wait(INSET.leaveDelay + 900);
    if (!insetting) errors.push('从窄条展开后（没拖动面板）鼠标移开应自动缩回');
    // 复位成展开状态，继续后面的测试
    await setInset(false, { immediate: true });
    await wait(420);

    // 拖过面板再移开鼠标：这次展开不算“悬停展开”，不应该自动缩回
    cancelHoverReveal();
    const hoverInsetBase = win.getBounds();
    dragTo({
      x: workArea.x + workArea.width - hoverInsetBase.width,
      y: hoverInsetBase.y,
      width: hoverInsetBase.width,
      height: hoverInsetBase.height
    });
    await wait(1500);
    if (!insetting) errors.push('拖到右边缘松手后没有缩进（后面的测试依赖缩进状态）');
    watchPointer({
      x: workArea.x + workArea.width - 3,
      y: win.getBounds().y + Math.round(win.getBounds().height / 2)
    });
    await wait(INSET.restoreDelay + 620);
    const hoverBase = win.getBounds();
    dragTo({
      x: hoverBase.x - 40,
      y: hoverBase.y + 30,
      width: hoverBase.width,
      height: hoverBase.height
    });
    await wait(700);
    watchPointer({ x: workArea.x + 40, y: workArea.y + 40 });
    await wait(INSET.hoverGrace + INSET.leaveDelay + 700);
    if (insetting) errors.push('拖动过面板后，鼠标移开不应再自动缩回');
    cancelHoverReveal();

    // 上边缘缩进：拖到屏幕顶端松手 → 只留顶部一条横窄条，鼠标移回即展开
    const topBase = win.getBounds();
    dragTo({
      x: workArea.x + 80,
      y: workArea.y,
      width: topBase.width,
      height: topBase.height
    });
    await wait(1600);
    const topInset = await win.webContents.executeJavaScript(`(() => {
      const handle = document.querySelector('#insetHandle');
      const bar = document.querySelector('.inset-bar');
      const handleBox = handle.getBoundingClientRect();
      const barBox = bar.getBoundingClientRect();
      return {
        inset: document.body.classList.contains('is-inset'),
        edge: document.body.dataset.edge,
        panelHidden: getComputedStyle(document.querySelector('#panel')).display === 'none',
        handleVisible: getComputedStyle(handle).display !== 'none',
        handleWidth: Math.round(handleBox.width),
        handleHeight: Math.round(handleBox.height),
        handleBottom: Math.round(handleBox.bottom),
        viewHeight: window.innerHeight,
        barTop: Math.round(barBox.top),
        barBottom: Math.round(barBox.bottom),
        barWidth: Math.round(barBox.width),
        barHeight: Math.round(barBox.height)
      };
    })()`);
    const topBounds = win.getBounds();
    if (!topInset.inset || !topInset.panelHidden) errors.push('拖到屏幕上边缘松手后没有缩进');
    if (topInset.edge !== 'top') errors.push('上边缘缩进时方位不是 top：' + topInset.edge);
    if (!topInset.handleVisible) errors.push('上边缘缩进后横向窄条不可见');
    if (topBounds.y !== workArea.y - topBounds.height + INSET.reveal) {
      errors.push('上边缘缩进后窗口未贴到屏幕顶部：y=' + topBounds.y);
    }
    if (topInset.handleHeight > INSET.reveal + 2 || topInset.handleWidth < 200) {
      errors.push(
        '上边缘的窄条没有横过来：' + topInset.handleWidth + '×' + topInset.handleHeight
      );
    }
    if (topInset.barWidth <= topInset.barHeight) {
      errors.push('上边缘窄条里的色条不是横向：' + topInset.barWidth + '×' + topInset.barHeight);
    }
    // 窗口是整体上移到屏幕外的，屏幕上只露出窗口最下面那 18px：
    // 窄条必须钉在窗口底部、色条也必须落在这 18px 之内，否则屏幕上什么都看不到
    if (topInset.viewHeight - topInset.handleBottom > 1) {
      errors.push(
        '上边缘的窄条没有钉在窗口底部（屏幕上不可见）：离底 ' + (topInset.viewHeight - topInset.handleBottom) + 'px'
      );
    }
    const barScreenTop = topBounds.y + topInset.barTop;
    const barScreenBottom = topBounds.y + topInset.barBottom;
    if (barScreenTop < workArea.y || barScreenBottom > workArea.y + INSET.reveal) {
      errors.push('上边缘的色条落在了屏幕可见范围之外：' + barScreenTop + '~' + barScreenBottom);
    }
    await shoot('shot-inset-top');

    watchPointer({ x: topBounds.x + Math.round(topBounds.width / 2), y: workArea.y + 2 });
    await wait(INSET.restoreDelay + 700);
    const topRestored = await win.webContents.executeJavaScript(
      `(() => ({ inset: document.body.classList.contains('is-inset'), edge: document.body.dataset.edge }))()`
    );
    const topRestoredBounds = win.getBounds();
    if (topRestored.inset) errors.push('上边缘缩进后鼠标移回窄条没有滑回面板');
    if (topRestoredBounds.y !== workArea.y) {
      errors.push('上边缘缩进恢复后窗口未回到屏幕顶部：y=' + topRestoredBounds.y);
    }
    if (topRestored.edge !== 'top' && topRestored.edge !== 'left' && topRestored.edge !== 'right') {
      errors.push('缩进恢复后窗口方位异常：' + topRestored.edge);
    }
    cancelHoverReveal();
    await setInset(false, { immediate: true });
    resetPosition();
    await wait(500);

    // 缩进状态下点 X：直接关掉面板（不留在屏边），重新打开时原位完整出现
    const closeBase = win.getBounds();
    dragTo({
      x: workArea.x + workArea.width - closeBase.width,
      y: workArea.y + 70,
      width: closeBase.width,
      height: closeBase.height
    });
    await wait(1500);
    if (!insetting) errors.push('缩进状态下点 X 的测试没能先进入缩进状态');
    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('.titlebar-actions [data-action="close"]').click(); return true; })()`
    );
    await wait(420);
    if (win.isVisible()) errors.push('缩进状态下点 X 后面的面板被隐藏了');
    if (insetting) errors.push('缩进状态下点 X 后仍处于缩进状态');
    revealWindow();
    await wait(480);
    const afterHideShow = await win.webContents.executeJavaScript(`(() => ({
      inset: document.body.classList.contains('is-inset'),
      panelVisible: getComputedStyle(document.querySelector('#panel')).display !== 'none'
    }))()`);
    const afterHideShowBounds = win.getBounds();
    if (!win.isVisible()) errors.push('隐藏后重新显示时窗口不可见');
    if (afterHideShow.inset || !afterHideShow.panelVisible) errors.push('隐藏后重新显示时面板状态异常');
    if (afterHideShowBounds.x + afterHideShowBounds.width > workArea.x + workArea.width + 1) {
      errors.push('隐藏后重新显示时窗口位置不正确：x=' + afterHideShowBounds.x);
    }

    // 重新显示后不会因为鼠标离开而缩进（展开状态只在拖到屏边时缩进）
    watchPointer({ x: workArea.x + 40, y: workArea.y + 40 });
    await wait(700);
    if (insetting) errors.push('重新显示后鼠标离开不应自动缩进');

    // 到点提醒：自动弹出 + 临时置顶（计划条不再闪烁）
    await shoot('shot-list');
    await shoot(
      'shot-list-bottom',
      `(() => { const list = document.querySelector('#list'); list.scrollTop = list.scrollHeight; return true; })()`
    );
    await shoot(
      'shot-done',
      `(() => { const list = document.querySelector('#list'); list.scrollTop = 0; document.querySelector('#viewTabs button[data-view="done"]').click(); return true; })()`
    );
    await shoot(
      'shot-back',
      `(() => { document.querySelector('#viewTabs button[data-view="active"]').click(); return true; })()`
    );
    // 悬停操作条必须压在右上角斜绑带之上（这里强制显示，便于人工核对层级）
    await shoot(
      'shot-actions',
      `(() => {
        const bar = document.querySelector('#list .card.sev-overdue .card-actions');
        if (bar) { bar.style.opacity = '1'; bar.style.transform = 'none'; }
        return true;
      })()`
    );

    // 设置：只剩三个开关（贴边吸附、说明文字、底部三个按钮都已去掉）
    const settingsState = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('.titlebar-actions [data-action="settings"]').click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const switches = Array.from(document.querySelectorAll('#settingsOverlay .switch-line strong')).map((el) => el.textContent.trim());
      const hints = Array.from(document.querySelectorAll('#settingsOverlay .form-hint')).map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
      const versionLine = document.querySelector('#settingsOverlay .version-line');
      const result = {
        switches,
        hasSnap: Boolean(document.querySelector('#setSnap')),
        buttonIds: Array.from(document.querySelectorAll('#settingsOverlay button')).map((el) => el.id || 'icon'),
        // 设置保存即时生效，弹窗最底下那条「完成」方块应已去掉
        hasFoot: Boolean(document.querySelector('#settingsOverlay .modal-foot')),
        hintCount: hints.length,
        hasShortcutHint: hints.some((text) => text.includes('快捷键') || text.includes('Ctrl')),
        hasDataDirHint: Boolean(document.querySelector('#dataDir')),
        versionText: versionLine ? versionLine.textContent.replace(/\\s+/g, ' ').trim() : '',
        versionLabel: versionLine ? versionLine.textContent.includes('计划提醒') : false,
        hasUninstallEntry: Boolean(document.querySelector('#settingsOverlay #btnUninstall')),
        hasUninstallBlock: Boolean(document.querySelector('#settingsOverlay #uninstallBlock')),
        soundHint: (() => {
          const line = Array.from(document.querySelectorAll('#settingsOverlay .switch-line small')).find((el) =>
            el.textContent.includes('不占用系统提示音')
          );
          return line ? line.textContent.trim() : '';
        })()
      };
      document.querySelector('#settingsOverlay [data-close="settingsOverlay"]').click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      return result;
    })()`);
    if (settingsState.hasSnap) errors.push('设置里仍保留「贴边吸附」开关');
    if (settingsState.switches.join('|') !== '贴边自动缩进|提示音|开机自动启动') {
      errors.push('设置里应只剩「贴边自动缩进 / 提示音 / 开机自动启动」三个开关：' + settingsState.switches.join(','));
    }
    if (settingsState.hasFoot) errors.push('设置弹窗最底层的「完成」方块还没有去掉');
    if (settingsState.buttonIds.join('|') !== 'icon') {
      errors.push('设置里应只留右上角 X，实际还有：' + settingsState.buttonIds.join(','));
    }
    if (settingsState.hintCount !== 2) errors.push('设置里的说明文字没有全部去掉，还剩 ' + settingsState.hintCount + ' 段');
    if (settingsState.hasShortcutHint) errors.push('设置里仍保留快捷键文案');
    if (settingsState.hasDataDirHint) errors.push('设置里仍保留数据目录文案');
    if (settingsState.versionLabel) errors.push('设置底部仍写着「计划提醒」');
    if (!/^PlanNudge \d+\.\d+\.\d+$/.test(settingsState.versionText)) {
      errors.push('设置底部的版本行应只剩「PlanNudge 版本号」：' + settingsState.versionText);
    }
    if (!settingsState.soundHint) errors.push('提示音说明文字没有写明不占用系统提示音');
    // 应用内不再提供卸载：设置里既不该有入口，也不该有整块「卸载」分区（卸载走开始菜单 / Windows 设置）
    if (settingsState.hasUninstallEntry) errors.push('设置里仍有「卸载本程序」入口，应已删除');
    if (settingsState.hasUninstallBlock) errors.push('设置里仍有「卸载」分区，应已删除');

    // 应用内法律层：设置里只剩一个「关于」超链接（网址样式，不再单列文档），点开就是离线阅读窗口（读 resources\legal\）
    const legalLinks = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('.titlebar-actions [data-action="settings"]').click();
      await new Promise((resolve) => setTimeout(resolve, 140));
      const links = Array.from(document.querySelectorAll('#settingsOverlay [data-legal]')).map((el) => ({
        key: el.dataset.legal,
        text: el.textContent.trim(),
        tag: el.tagName,
        title: el.getAttribute('title') || ''
      }));
      const chips = document.querySelectorAll('#settingsOverlay .legal-links, #settingsOverlay .legal-links a').length;
      const hint = ((document.querySelector('#aboutHint') || {}).textContent || '').trim();
      const site = ((document.querySelector('#aboutSite') || {}).textContent || '').trim().replace(/\\s+/g, ' ');
      const siteHref = ((document.querySelector('#aboutSite') || {}).href || '');
      document.querySelector('#aboutOpen').click();
      await new Promise((resolve) => setTimeout(resolve, 700));
      document.querySelector('#settingsOverlay [data-close="settingsOverlay"]').click();
      return { links, chips, hint, site, siteHref };
    })()`);
    if (legalLinks.links.length !== 1) {
      errors.push('设置里的关于入口应只剩 1 个「关于」超链接，实际 ' + legalLinks.links.length + ' 个');
    }
    const aboutEntry = legalLinks.links[0] || {};
    if (aboutEntry.key !== 'privacy') errors.push('「关于」应打开默认文档（privacy），实际标识：' + aboutEntry.key);
    if (aboutEntry.text !== '关于') errors.push('「关于」入口的文案不对：' + aboutEntry.text);
    if (aboutEntry.tag !== 'A') errors.push('「关于」应是网址样式的 <a> 超链接，实际是 ' + aboutEntry.tag);
    if (!aboutEntry.title) errors.push('「关于」超链接缺少悬停说明');
    if (legalLinks.chips !== 0) errors.push('设置里又出现了单独的文档胶囊入口：' + legalLinks.chips + ' 个');
    // 链接下面那行状态说明：只给非技术用户留一句「完全离线」，不再堆说明段落
    if (legalLinks.hint.indexOf('完全离线') === -1 || legalLinks.hint.indexOf('不联网') === -1) {
      errors.push('关于分区缺少「完全离线 / 不联网」说明：' + legalLinks.hint);
    }
    // 右上角只允许「版权 + 官网」这一行，域名必须是真的链接、不能再有说明文字
    if (legalLinks.site.indexOf('bluepod.com.cn') === -1) {
      errors.push('关于分区没有显示官网 / 版权：' + legalLinks.site);
    }
    if (legalLinks.siteHref.indexOf('https://bluepod.com.cn/') !== 0) {
      errors.push('官网链接地址不正确：' + legalLinks.siteHref);
    }
    if (!legalWin || legalWin.isDestroyed()) {
      errors.push('点「关于」没有打开阅读窗口');
    } else {
      await wait(400);
      // 「关于」默认打开隐私政策：先记下默认标题，再切到「用户协议」核对渲染
      const legalState = await legalWin.webContents.executeJavaScript(`(async () => {
        const initialTitle = ((document.querySelector('#legalDocTitle') || {}).textContent || '').trim();
        const tabs = Array.from(document.querySelectorAll('#legalTabs button')).map((el) => el.textContent.trim());
        document.querySelector('#legalTabs [data-doc="eula"]').click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        return {
          initialTitle,
          tabs,
          title: ((document.querySelector('#legalDocTitle') || {}).textContent || '').trim(),
          meta: ((document.querySelector('#legalDocMeta') || {}).textContent || '').trim(),
          bodyLength: ((document.querySelector('#legalBody') || {}).textContent || '').length,
          bodyText: ((document.querySelector('#legalBody') || {}).textContent || '').slice(0, 4000),
          headings: document.querySelectorAll('#legalBody h2, #legalBody h3').length,
          tables: document.querySelectorAll('#legalBody table').length,
          hasError: Boolean(document.querySelector('#legalBody .is-error'))
        };
      })()`);
      if (legalState.initialTitle !== '隐私政策') {
        errors.push('阅读窗口应默认打开隐私政策，实际：' + legalState.initialTitle);
      }
      if (legalState.tabs.length !== 3) errors.push('阅读窗口应有 3 个文档切换标签，实际 ' + legalState.tabs.length);
      if (legalState.title !== '用户协议') errors.push('阅读窗口标题不正确：' + legalState.title);
      if (!legalState.meta) errors.push('阅读窗口没有显示文档来源');
      if (legalState.hasError) errors.push('阅读窗口读取许可协议失败');
      if (legalState.bodyLength < 1500) errors.push('许可协议正文过短，可能没读到文件：' + legalState.bodyLength);
      if (legalState.bodyText.indexOf('MIT') === -1) errors.push('许可协议正文里没有 MIT 字样，渲染可能出错');
      if (legalState.bodyText.indexOf('**') !== -1) errors.push('许可协议正文里残留未解析的 ** 标记');
      if (legalState.bodyText.indexOf('## ') !== -1) errors.push('许可协议正文里残留未解析的标题标记');
      if (legalState.headings < 8) errors.push('许可协议没有被渲染成标题结构，标题只有 ' + legalState.headings + ' 个');
      await shootLegal('legal-eula');

      // 切到「开源许可与第三方组件」：MIT / 第三方 / 商标三份原文拼成一页，标题来自 i18n
      const licenses = await legalWin.webContents.executeJavaScript(`(async () => {
        document.querySelector('#legalTabs [data-doc="licenses"]').click();
        await new Promise((resolve) => setTimeout(resolve, 450));
        const text = String((document.querySelector('#legalBody') || {}).textContent || '');
        return {
          title: ((document.querySelector('#legalDocTitle') || {}).textContent || '').trim(),
          meta: ((document.querySelector('#legalDocMeta') || {}).textContent || '').trim(),
          length: text.length,
          headings: document.querySelectorAll('#legalBody h2, #legalBody h3').length,
          hasMit: text.indexOf('MIT License') !== -1,
          hasElectron: text.indexOf('Electron') !== -1,
          hasTrademark: text.indexOf('bluepod.com.cn') !== -1,
          rawMarks: text.indexOf('## ') !== -1,
          hasError: Boolean(document.querySelector('#legalBody .is-error'))
        };
      })()`);
      if (licenses.title !== '开源许可与第三方组件') errors.push('开源许可页标题不对：' + licenses.title);
      if (licenses.hasError) errors.push('开源许可页读取失败');
      if (licenses.meta.indexOf('LICENSE') === -1) errors.push('开源许可页没有显示文档来源：' + licenses.meta);
      if (licenses.length < 4000) errors.push('开源许可页正文过短，三份文件可能没拼全：' + licenses.length);
      if (!licenses.hasMit || !licenses.hasElectron || !licenses.hasTrademark) {
        errors.push(
          '开源许可页缺少某份原文：MIT=' + licenses.hasMit + ' / Electron=' + licenses.hasElectron +
            ' / 商标=' + licenses.hasTrademark
        );
      }
      if (licenses.headings < 3) errors.push('开源许可页没有渲染出三节标题：' + licenses.headings);
      if (licenses.rawMarks) errors.push('开源许可页残留未解析的标题标记');
      await shootLegal('legal-licenses');

      // 切到隐私政策：那份文档里有表格，用来验证表格与标题切换都没坏
      const privacy = await legalWin.webContents.executeJavaScript(`(async () => {
        document.querySelector('#legalTabs [data-doc="privacy"]').click();
        await new Promise((resolve) => setTimeout(resolve, 450));
        return {
          title: ((document.querySelector('#legalDocTitle') || {}).textContent || '').trim(),
          tables: document.querySelectorAll('#legalBody table').length,
          rows: document.querySelectorAll('#legalBody tbody tr').length,
          hasError: Boolean(document.querySelector('#legalBody .is-error'))
        };
      })()`);
      if (privacy.title !== '隐私政策') errors.push('切到隐私政策后标题不对：' + privacy.title);
      if (privacy.hasError) errors.push('隐私政策读取失败');
      if (privacy.tables < 1 || privacy.rows < 2) {
        errors.push('隐私政策的表格没有被渲染：表 ' + privacy.tables + ' 个 / 行 ' + privacy.rows + ' 行');
      }
      await shootLegal('legal-privacy');
      legalWin.close();
      await wait(250);
    }
    if (!win.isAlwaysOnTop()) errors.push('面板应始终保持置顶');
    // 缩进状态下到点：面板应整块弹回原位（不能只露出屏边的一条窄边）
    const announceBase = win.getBounds();
    dragTo({
      x: workArea.x + 80,
      y: announceBase.y + 24,
      width: announceBase.width,
      height: announceBase.height
    });
    await wait(700);
    dragTo({
      x: workArea.x + workArea.width - announceBase.width,
      y: announceBase.y + 24,
      width: announceBase.width,
      height: announceBase.height
    });
    await wait(1200);
    if (!insetting) errors.push('到点提醒前未能进入缩进状态');
    // 到点提醒只走项目自己的两种形态：缩进条先闪 → 面板弹出提醒框；状态栏图标同时闪
    const alertTarget = store.reminders.find((item) => item.id === 'smoke-c');
    await startAlert(alertTarget);
    await wait(600);
    const announceState = await win.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('#list .card[data-id="smoke-c"]');
      return {
        // 常驻的“计划条闪烁”（is-flashing）已彻底去掉；现在只有从提醒卡点开面板时闪三下（is-pulse）
        hasFlashRule: (() => {
          try {
            return Array.from(document.styleSheets).some((sheet) =>
              Array.from(sheet.cssRules || []).some((rule) => String(rule.cssText).includes('is-flashing'))
            );
          } catch (error) {
            return false;
          }
        })(),
        countdown: card ? String((card.querySelector('.countdown') || {}).textContent || '').trim() : '',
        inset: document.body.classList.contains('is-inset'),
        panelVisible: getComputedStyle(document.querySelector('#panel')).display !== 'none',
        alertVisible: !document.querySelector('#alertLayer').hidden,
        alertTitle: document.querySelector('#alertTitle').textContent.trim(),
        alertTime: document.querySelector('#alertTime').textContent.trim(),
        alertNote: document.querySelector('#alertNote').textContent.trim(),
        hasOpacitySetting: Boolean(document.querySelector('#setOpacity'))
      };
    })()`);
    if (announceState.hasFlashRule) errors.push('计划条闪烁样式还没有删掉');
    if (!announceState.countdown) errors.push('到点提醒后计划条右侧没有倒计时');
    if (!announceState.alertVisible) errors.push('到点提醒没有弹出提醒框');
    if (!announceState.alertTitle.includes('24 小时')) errors.push('提醒框标题不正确：' + announceState.alertTitle);
    if (!announceState.alertTime.startsWith('执行时间')) errors.push('提醒框没有写明执行时间：' + announceState.alertTime);
    if (!announceState.alertNote) errors.push('提醒框没有带出计划备注');
    if (!trayBlinkTimer) errors.push('到点提醒没有让状态栏（托盘）图标闪烁');
    const announceBounds = win.getBounds();
    if (!announceState.panelVisible) errors.push('到点提醒后面板未弹出');
    if (announceBounds.x !== workArea.x + workArea.width - announceBounds.width) {
      errors.push('到点提醒后窗口未回到展开位置：x=' + announceBounds.x);
    }
    if (announceState.inset) errors.push('到点提醒后仍处于缩进状态');
    if (!win.isAlwaysOnTop()) errors.push('到点提醒后面板未置顶');
    if (announceState.hasOpacitySetting) errors.push('设置里仍存在透明度调节');
    await shoot('shot-alert');

    // 点提醒框右上角 X：提醒框关闭、状态栏图标停止闪烁，缩进进来的面板缩回边缘条
    await win.webContents.executeJavaScript(
      `(() => { document.querySelector('#btnCloseAlert').click(); return true; })()`
    );
    await wait(900);
    const alertClosed = await win.webContents.executeJavaScript(`(() => ({
      hidden: document.querySelector('#alertLayer').hidden,
      inset: document.body.classList.contains('is-inset'),
      handleVisible: getComputedStyle(document.querySelector('#insetHandle')).display !== 'none',
      handleAlerting: document.querySelector('#insetHandle').classList.contains('is-alerting')
    }))()`);
    if (!alertClosed.hidden) errors.push('点提醒框的 X 后提醒框没有关闭');
    if (alertState) errors.push('关闭提醒框后主进程仍保留提醒状态');
    if (trayBlinkTimer) errors.push('关闭提醒框后状态栏（托盘）图标仍在闪烁');
    if (alertClosed.handleAlerting) errors.push('关闭提醒框后窄条仍在闪烁');
    if (!alertClosed.inset || !alertClosed.handleVisible) {
      errors.push('从缩进状态弹出的提醒，关闭后没有缩回边缘条');
    }
    await setInset(false, { immediate: true });
    await wait(420);

    // —— 面板关掉（只留状态栏）时到点：状态栏图标闪烁 + 任务栏图标正上方弹出小提醒卡 ——
    hideWindow();
    await wait(240);
    if (win.isVisible()) errors.push('托盘提醒测试前没能关掉面板');
    const trayReminder = store.reminders.find((item) => item.id === 'smoke-c');
    await startAlert(trayReminder);
    await wait(700);
    if (!toastWin || toastWin.isDestroyed()) {
      errors.push('面板关闭时到点没有在状态栏上方弹出提醒卡');
    } else {
      if (toastWin.webContents.isLoading()) {
        await new Promise((resolve) => toastWin.webContents.once('did-finish-load', resolve));
        await wait(400);
      }
      const toastState = await toastWin.webContents.executeJavaScript(`(() => ({
        title: document.querySelector('#toastTitle').textContent.trim(),
        time: document.querySelector('#toastTime').textContent.trim(),
        countdown: document.querySelector('#toastCountdown').textContent.trim(),
        label: document.querySelector('#toastLabel').textContent.trim(),
        hasClose: Boolean(document.querySelector('#btnToastClose')),
        tone: document.body.className
      }))()`);
      const toastFrame = toastWin.getBounds();
      if (!toastState.title.includes('24 小时')) errors.push('提醒卡标题不正确：' + toastState.title);
      if (!toastState.time.startsWith('执行时间')) errors.push('提醒卡没有写明执行时间：' + toastState.time);
      if (!/^[0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(toastState.countdown)) {
        errors.push('提醒卡没有显示倒计时：' + toastState.countdown);
      }
      if (!toastState.label) errors.push('提醒卡没有倒计时的说明文字');
      if (!toastState.hasClose) errors.push('提醒卡上没有关闭按钮');
      if (!toastState.tone.includes('tone-urgent')) errors.push('提醒卡没有按 24 小时内的时效着色：' + toastState.tone);
      if (!toastWin.isVisible()) errors.push('提醒卡创建后没有显示');
      if (toastFrame.width !== TOAST.width || toastFrame.height !== TOAST.height) {
        errors.push('提醒卡尺寸异常：' + JSON.stringify(toastFrame));
      }
      if (toastFrame.y + toastFrame.height > workArea.y + workArea.height + 1) {
        errors.push('提醒卡压在了任务栏上（应贴在任务栏上方）：y=' + toastFrame.y);
      }
      if (toastFrame.x + toastFrame.width / 2 < workArea.x + workArea.width / 2) {
        errors.push('提醒卡没有出现在右下角任务栏附近：x=' + toastFrame.x);
      }
      if (toastFrame.y < workArea.y) errors.push('提醒卡跑到了工作区外面：y=' + toastFrame.y);
    }
    if (!trayBlinkTimer) errors.push('面板关闭时到点没有让状态栏（托盘）图标闪烁');
    await shootToast('shot-toast');

    // 点提醒卡本体 → 打开面板：卡片已经把标题 / 时间 / 倒计时给过了，
    // 面板里不再重复弹提醒框，只让对应的计划闪几下，并把这次提醒收掉
    if (toastWin && !toastWin.isDestroyed()) {
      await toastWin.webContents.executeJavaScript(
        `(() => { document.querySelector('#toastCard').click(); return true; })()`
      );
    }
    await wait(800);
    if (!win.isVisible()) errors.push('点提醒卡没有打开面板');
    if (toastWin && toastWin.isVisible()) errors.push('点提醒卡打开面板后提醒卡没有收起');
    const afterToastOpen = await win.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('#list .card[data-id="smoke-c"]');
      return {
        alertVisible: !document.querySelector('#alertLayer').hidden,
        pulsing: Boolean(card && card.classList.contains('is-pulse')),
        pulseRule: (() => {
          try {
            return Array.from(document.styleSheets).some((sheet) =>
              Array.from(sheet.cssRules || []).some((rule) => String(rule.cssText).includes('is-pulse'))
            );
          } catch (error) {
            return false;
          }
        })()
      };
    })()`);
    if (afterToastOpen.alertVisible) errors.push('点提醒卡打开面板后又重复弹了一次提醒框');
    if (!afterToastOpen.pulsing) errors.push('点提醒卡打开面板后对应的计划没有闪几下');
    if (!afterToastOpen.pulseRule) errors.push('计划闪几下的样式（is-pulse）没有写进样式表');
    if (alertState) errors.push('点提醒卡打开面板后主进程仍保留提醒状态');
    if (trayBlinkTimer) errors.push('点提醒卡打开面板后状态栏（托盘）图标仍在闪烁');

    // 这次提醒已经处理过：再关掉面板不该又弹一次提醒卡；下一次到点才重新提醒
    hideWindow();
    await wait(260);
    if (toastWin && toastWin.isVisible()) errors.push('提醒处理过后再关掉面板不应重新弹出提醒卡');
    await startAlert(trayReminder);
    await wait(650);
    if (toastWin && !toastWin.isDestroyed()) {
      await toastWin.webContents.executeJavaScript(
        `(() => { document.querySelector('#btnToastClose').click(); return true; })()`
      );
    }
    await wait(700);
    if (toastWin && toastWin.isVisible()) errors.push('点提醒卡上的 X 后卡片没有消失');
    if (alertState) errors.push('点提醒卡上的 X 后主进程仍保留提醒状态');
    if (trayBlinkTimer) errors.push('点提醒卡上的 X 后状态栏（托盘）图标仍在闪烁');
    revealWindow();
    await wait(480);
    if (!win.isVisible()) errors.push('托盘提醒测试后无法重新打开面板');

    // 模态框（设置 / 新建计划）的浅色玻璃皮肤
    await shoot('shot-settings', `(() => { document.querySelector('[data-action="settings"]').click(); return true; })()`);
    await win.webContents.executeJavaScript(`(() => { document.querySelector('#settingsOverlay').hidden = true; return true; })()`);
    await shoot('shot-editor', `(() => { document.querySelector('#btnQuickAdd').click(); return true; })()`);
    await shoot('shot-datepicker', `(() => { document.querySelector('#btnPickDate').click(); return true; })()`);
    await shoot('shot-timepicker', `(() => { document.querySelector('#btnPickTime').click(); return true; })()`);
    await win.webContents.executeJavaScript(`(() => { document.querySelector('#editorOverlay').hidden = true; return true; })()`);

    // 清空已完成：第一次点只进确认态（不删记录），第二次点才真的清空
    const clearFlow = await win.webContents.executeJavaScript(`(async () => {
      const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      document.querySelector('#viewTabs button[data-view="done"]').click();
      await tick(140);
      const button = document.querySelector('#btnClearDone');
      const before = document.querySelectorAll('#list .card').length;
      const initial = { visible: !button.hidden, text: button.textContent.trim() };
      button.click();
      await tick(140);
      const confirming = {
        text: button.textContent.trim(),
        classed: button.classList.contains('confirming'),
        cards: document.querySelectorAll('#list .card').length,
        doneCount: document.querySelector('#cntDone').textContent.trim()
      };
      button.click();
      await tick(260);
      const after = {
        cards: document.querySelectorAll('#list .card').length,
        doneCount: document.querySelector('#cntDone').textContent.trim(),
        hidden: button.hidden,
        emptyVisible: Boolean(document.querySelector('#list .empty'))
      };
      document.querySelector('#viewTabs button[data-view="active"]').click();
      await tick(140);
      return { before, initial, confirming, after, activeCount: document.querySelector('#cntActive').textContent.trim() };
    })()`);
    if (clearFlow.before < 1) errors.push('清空测试前已完成里没有记录');
    if (!clearFlow.initial.visible) errors.push('已完成视图里没有显示清空按钮');
    if (clearFlow.initial.text !== '清空') {
      errors.push('清空按钮文案应只有「清空」：' + clearFlow.initial.text);
    }
    if (!clearFlow.confirming.classed || !clearFlow.confirming.text.includes('确认清空')) {
      errors.push('第一次点清空没有进入确认态：' + JSON.stringify(clearFlow.confirming));
    }
    if (clearFlow.confirming.cards !== clearFlow.before) {
      errors.push('第一次点清空就删掉了记录（防呆失效）：' + clearFlow.confirming.cards);
    }
    if (clearFlow.after.cards !== 0 || clearFlow.after.doneCount !== '0') {
      errors.push('第二次点清空没有清掉记录：' + JSON.stringify(clearFlow.after));
    }
    if (!clearFlow.after.emptyVisible) errors.push('清空后已完成视图没有显示空状态');
    if (!clearFlow.after.hidden) errors.push('清空后清空按钮没有隐藏');
    if (clearFlow.activeCount !== '6') errors.push('清空已完成不应影响进行中的计划：' + clearFlow.activeCount);

    // 到执行时间仍未完成：真的走一次 fireNotification，确认只提醒一次并把进度写进数据
    const dueProbeId = 'smoke-due-once';
    const dueProbeAt = Date.now() - 60000;
    store.reminders.push({
      id: dueProbeId,
      title: '冒烟测试 · 到点未执行',
      dueAt: dueProbeAt,
      remindBeforeMin: 0,
      repeat: 'none',
      done: false,
      createdAt: dueProbeAt - 60000
    });
    store.save();
    fireNotification(dueProbeId, dueProbeAt);
    const dueProbe = store.reminders.find((item) => item.id === dueProbeId) || {};
    if (dueProbe.notifiedFor !== dueProbeAt || dueProbe.overdueAlerted !== true) {
      errors.push(
        '到点未完成没有记成已提醒：' +
          JSON.stringify({ notifiedFor: dueProbe.notifiedFor, overdueAlerted: dueProbe.overdueAlerted })
      );
    }
    if (nextAlertAt(dueProbe, Date.now(), true) !== null) {
      errors.push('到点提醒响过一次后不应再排下一次提醒');
    }
    if (alertState && 'attempt' in alertState) errors.push('提醒框里仍带「第 N 次提醒」字段');
    store.reminders = store.reminders.filter((item) => item.id !== dueProbeId);
    store.save();
    closeAlert({ reinset: false });
    await wait(120);
    if (alertState) errors.push('到点提醒测试后提醒框没有收掉');

    if (errors.length) {
      console.error('[smoke] FAIL\n - ' + errors.join('\n - '));
      setTimeout(() => app.exit(1), 200);
      return;
    }
    console.log(
      '[smoke] PASS：启动贴右常驻置顶、页头页脚不透明、全局文字颜色不带透明度、页眉「下一项」与页脚「N 项进行中」文案已移除、右上角只剩设置与 X 且点 X 直接关掉面板（不缩进、状态栏图标留着）、关掉后能重新打开、悬停展开后鼠标移开自动缩回（拖过面板就不缩）、拖到屏幕左 / 右 / 上边缘才吸附缩进（上边缘是横向窄条）、设置里只剩「贴边自动缩进 / 提示音 / 开机自动启动」三个开关（贴边吸附、说明文字、底部三个按钮与快捷键文案都已去掉）、排序、红/黄/蓝/绿色块分级（「距执行」按日历日算：28 号 30 天、29 号 31 天）、到点卡片用叹号三角 + 右上角斜绑带「未执行」且不显示任何计时（操作条在其上层）、中间无内框、右侧倒计时、字号、编辑里已无必填星号、「标为重要」、重复提醒 / 最多提醒与底部整段提示文案、弹窗遮罩与圆角面板完全重合（没有外层直角矩形）、点日期即完成并收起（无「完成」按钮）、点分钟即录入并收起、新增与持久化、提前提醒用「数量 + 单位」覆盖分/时/天/周/月/年、「按执行时间」小按钮一点把提前量填 0 并实心高亮（改数字后高亮取消、单位不动）、每年重复、卡片上的执行时间带年份（2026年12月5日 周六 17:00）且不再显示提前量、提前时刻响过一次后执行时间仍未完成再提醒一次且之后不再提醒（保存与完成不弹提醒）、休眠唤醒后立即补发睡梦中错过的提醒、长周期计划（几个月 / 一年后到点）不会被定时器上限截成 1ms 无限提醒、窗口滑动动画的坐标始终是 int32 整数（系统校时回拨也不会把主进程弹成 JS 错误框）、计划条平时不再闪烁、重复计划完成后在已完成留记录并可覆盖回进行中、已完成不可编辑且页脚「清空」需二次确认并只影响已完成、缩进与恢复、缩进后隐藏再弹出、到点弹出提醒框 + 窄条与状态栏图标闪烁、点 X 关闭提醒框即停止闪烁并缩回边缘条、面板关闭时到点在任务栏图标正上方弹出只含标题 / 时间 / 倒计时的提醒卡、点提醒卡打开面板（不再重复弹提醒框，只让对应计划闪三下）、点提醒卡上的 X 关闭提示并停止闪烁均正常'
    );
    setTimeout(() => app.exit(0), 200);
  } catch (error) {
    console.error('[smoke] ERROR', error);
    setTimeout(() => app.exit(1), 200);
  }
}
