'use strict';

// 状态栏上方的小提醒卡：显示标题、执行时间与实时倒计时。
// 点卡片打开面板，点右上角 X 关掉提示并让主进程停止状态栏图标闪烁。

const DAY = 24 * 60 * 60 * 1000;
const $ = (selector) => document.querySelector(selector);

let payload = null;
let tickTimer = null;
let audioCtx = null;

function pad(value) {
  return String(value).padStart(2, '0');
}

function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  return `${pad(hours)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

// 距执行天数：按「日历日」相减（今天 0 点 → 执行日 0 点），与面板上的数字保持一致
function calendarDayGap(ts, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const target = new Date(ts);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - start.getTime()) / DAY);
}

// 执行时间：今天 / 明天 / 具体日期 + 时:分；具体日期一直带年份
function timeText(ts) {
  const date = new Date(ts);
  const now = new Date();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dayGap = calendarDayGap(ts, now.getTime());
  if (dayGap === 0) return `今天 ${time}`;
  if (dayGap === 1) return `明天 ${time}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${weekdays[date.getDay()]} ${time}`;
}

// 倒计时：24 小时内走秒表，其余按天 / 年；到点后只写一句「已到时间」
function countdownInfo(dueAt, now) {
  const diff = dueAt - now;
  if (diff <= 0) return { tone: 'overdue', label: '状态', text: '已到时间', clock: false };
  if (diff < DAY) return { tone: 'urgent', label: '距执行', text: clockText(diff), clock: true };
  const days = calendarDayGap(dueAt, now);
  if (days <= 3) return { tone: 'soon', label: '还有', text: `${days} 天`, clock: false };
  if (days < 365) return { tone: 'later', label: '还有', text: `${days} 天`, clock: false };
  return { tone: 'later', label: '还有', text: `${(days / 365).toFixed(1)} 年`, clock: false };
}

function render() {
  if (!payload) return;
  const info = countdownInfo(payload.dueAt, Date.now());
  document.body.classList.remove('tone-overdue', 'tone-urgent', 'tone-soon', 'tone-later');
  document.body.classList.add(`tone-${info.tone}`);
  const countdown = $('#toastCountdown');
  countdown.textContent = info.text;
  countdown.classList.toggle('clock', info.clock);
  $('#toastLabel').textContent = info.label;
}

// 自成一套的柔和提示音（正弦双音 + 低通），与面板里的提醒音完全一致
function playChime() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    audioCtx = audioCtx || new Ctor();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => undefined);

    const ctx = audioCtx;
    const start = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.value = 0.16;
    const softener = ctx.createBiquadFilter();
    softener.type = 'lowpass';
    softener.frequency.value = 2200;
    master.connect(softener);
    softener.connect(ctx.destination);

    [
      { freq: 1046.5, at: 0, length: 0.55, level: 0.5 },
      { freq: 783.99, at: 0.17, length: 0.72, level: 0.34 }
    ].forEach((note) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.freq;
      const from = start + note.at;
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(note.level, from + 0.035);
      gain.gain.exponentialRampToValueAtTime(0.0001, from + note.length);
      osc.connect(gain);
      gain.connect(master);
      osc.start(from);
      osc.stop(from + note.length + 0.05);
    });

    setTimeout(() => {
      try {
        master.disconnect();
        softener.disconnect();
      } catch (error) {
        // 忽略已断开的节点
      }
    }, 1600);
  } catch (error) {
    // 音频不可用时静默：卡片与闪烁仍然照常工作
  }
}

function apply(next) {
  payload = {
    title: String((next && next.title) || '计划到点'),
    dueAt: Number(next && next.dueAt) || Date.now(),
    sound: !next || next.sound !== false
  };

  $('#toastTitle').textContent = payload.title;
  $('#toastTime').textContent = `执行时间 ${timeText(payload.dueAt)}`;
  $('#toastCard').title = `点击打开面板 · ${payload.title}`;
  render();

  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(render, 1000);

  // 每次都重放一次上浮动画，让新提醒看得出来是刚出现的
  const card = $('#toastCard');
  card.classList.remove('is-in');
  void card.offsetWidth;
  card.classList.add('is-in');

  if (payload.sound) playChime();
}

window.plannudgeToast.onShow(apply);

// 点卡片本体：打开面板
$('#toastCard').addEventListener('click', (event) => {
  if (event.target.closest('#btnToastClose')) return;
  window.plannudgeToast.open();
});

// 点 X：关闭提示，同时让主进程停掉状态栏图标闪烁
$('#btnToastClose').addEventListener('click', (event) => {
  event.stopPropagation();
  window.plannudgeToast.close();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.plannudgeToast.close();
});
