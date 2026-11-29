'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const { t, raw } = window.I18N;

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// 提前提醒的上限（两年）与可选单位：「数量 + 单位」从分钟一直覆盖到年
const MAX_REMIND_MIN = 60 * 24 * 366 * 2;
const REMIND_UNITS = [
  { minutes: 525600, label: raw('unit.year') },
  { minutes: 43200, label: raw('unit.month') },
  { minutes: 10080, label: raw('unit.week') },
  { minutes: 1440, label: raw('unit.day') },
  { minutes: 60, label: raw('unit.hour') }
];

const state = {
  reminders: [],
  settings: {},
  edge: 'right',
  view: 'active',
  editingId: null,
  editorDue: 0,
  version: '',
  canAutoLaunch: false,
  canUninstall: false,
  loaded: false,
  saving: false,
  inset: false,
  modalOpen: false,
  alert: null
};

let deleteTimer = null;
let toastTimer = null;
let clearTimer = null;
// “对应的计划闪三下”的收尾计时器（闪完把类名摘掉，动画下次才能重播）
let pulseTimer = null;
// 主进程发来的柔和提示音需要一个 AudioContext；首次播放时按需创建
let audioCtx = null;

// 日期 / 时间选择器的临时状态：只保存当前展开的月份，选中值统一放在 state.editorDue
const picker = {
  open: false,
  side: 'date',
  viewYear: 0,
  viewMonth: 0
};

const WEEK_LABELS = raw('date.weekdayShort');
const MINUTE_STEP = 5;

document.addEventListener('DOMContentLoaded', init);

async function init() {
  window.I18N.applyStaticText();
  bindEvents();
  subscribeToMain();

  try {
    const snapshot = await window.plannudge.getState();
    state.reminders = Array.isArray(snapshot.reminders) ? snapshot.reminders : [];
    state.settings = snapshot.settings || {};
    state.edge = ['left', 'right', 'top'].includes(snapshot.edge) ? snapshot.edge : 'right';
    state.version = snapshot.version || '1.1.0';
    state.canAutoLaunch = Boolean(snapshot.canAutoLaunch);
  state.canUninstall = Boolean(snapshot.canUninstall);
    state.inset = Boolean(snapshot.inset);
    state.alert = snapshot.alert || null;
  } catch (error) {
    toast(t('msg.loadFailed', { error: error.message }));
  }

  state.loaded = true;
  document.body.dataset.edge = state.edge;
  document.body.classList.toggle('is-inset', state.inset);
  $('#appVersion').textContent = state.version;
  syncSettingsForm();
  render();
  if (state.alert) showAlert(state.alert);

  setInterval(tick, 1000);
}

function subscribeToMain() {
  window.plannudge.onInset((payload) => {
    if (!payload) return;
    // 缩进方位可能是左 / 右 / 上：上边缘的窄条是横着的，靠 body[data-edge="top"] 切换样式
    if (payload.edge === 'left' || payload.edge === 'right' || payload.edge === 'top') {
      state.edge = payload.edge;
      document.body.dataset.edge = payload.edge;
    }
    document.body.classList.toggle('is-inset', Boolean(payload.inset));
    state.inset = Boolean(payload.inset);
    if (payload.inset) {
      closeAllOverlays();
      hideAlert();
    }
  });

  window.plannudge.onReminders((list) => {
    state.reminders = Array.isArray(list) ? list : [];
    render();
  });

  // 到点提醒：切到「进行中」并把对应的计划滚到眼前（不再闪烁计划条）
  window.plannudge.onFocusReminder((payload) => {
    const id = typeof payload === 'string' ? payload : payload && payload.id;
    if (!id) return;
    state.view = 'active';
    setActiveViewButton();
    render();
    focusCard(id);
  });

  // 提醒框内容（null 表示关闭）；缩进时主进程先让窄条闪一下再弹出
  window.plannudge.onAlert((payload) => {
    if (payload) showAlert(payload);
    else hideAlert();
  });

  window.plannudge.onAlerting((active) => {
    const handle = $('#insetHandle');
    if (handle) handle.classList.toggle('is-alerting', Boolean(active));
  });

  window.plannudge.onChime(() => playChime());

  // 从任务栏上方的小提醒卡点开面板：卡片已经写清是哪条计划了，面板里不再弹提醒框，
  // 只切到「进行中」、滚到对应计划并让它闪三下，省得同一条提醒弹两次
  window.plannudge.onFlashReminder((payload) => {
    const id = typeof payload === 'string' ? payload : payload && payload.id;
    if (!id) return;
    state.view = 'active';
    setActiveViewButton();
    render();
    focusCard(id);
    flashCard(id);
  });

  window.plannudge.onNewReminder(() => openEditor());
}

// 提醒时把对应计划滚到列表中间，让用户一眼看到是哪一条
function focusCard(id) {
  const card = $(`#list .card[data-id="${CSS.escape(String(id))}"]`);
  if (!card) return;
  card.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// 对应的计划原地震三下（0.42s × 3 ≈ 1.26s）：从提醒卡点开面板时靠它指路，不再重复弹提醒框
function flashCard(id) {
  const card = $(`#list .card[data-id="${CSS.escape(String(id))}"]`);
  if (!card) return;
  card.classList.remove('is-pulse');
  // 读一次布局强制回流，连着两次点开也能重新播放动画
  void card.offsetWidth;
  card.classList.add('is-pulse');
  if (pulseTimer) clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => {
    pulseTimer = null;
    card.classList.remove('is-pulse');
  }, 1300);
}

// 到点提醒框：只有一张卡片，点右上角 X 关闭（同时让主进程停止闪烁）
function showAlert(payload) {
  const layer = $('#alertLayer');
  if (!layer) return;
  if (!payload) {
    hideAlert();
    return;
  }
  state.alert = payload;
  $('#alertTitle').textContent = payload.title || t('alert.title');
  $('#alertTime').textContent = payload.dueAt
    ? t('alert.dueAt', { time: formatDate(payload.dueAt) })
    : '';

  const note = $('#alertNote');
  note.textContent = payload.note || '';
  note.hidden = !payload.note;

  const repeat = $('#alertRepeat');
  repeat.textContent = payload.repeat ? t('repeat.prefix', { repeat: payload.repeat }) : '';
  repeat.hidden = !payload.repeat;

  layer.hidden = false;
}

function hideAlert() {
  state.alert = null;
  const layer = $('#alertLayer');
  if (layer) layer.hidden = true;
  const handle = $('#insetHandle');
  if (handle) handle.classList.remove('is-alerting');
}

function closeAlert() {
  hideAlert();
  try {
    window.plannudge.closeAlert();
  } catch (error) {
    // 旧版主进程没有该通道时静默忽略
  }
}

// 自成一套的柔和提示音（正弦双音 + 低通），刻意不和 Windows 自带提醒声重复
function playChime() {
  if (state.settings.sound === false) return;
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
    // 音频不可用时静默：提醒框与闪烁仍然照常工作
  }
}

function render() {
  setActiveViewButton();
  renderList();
  updateCounts();
  syncClearButton();
  updateEdgeIndicator();
}

function activeReminders() {
  return state.reminders.filter((reminder) => !reminder.done);
}

function doneReminders() {
  return state.reminders.filter((reminder) => reminder.done);
}

function nextActive() {
  return activeReminders().reduce((next, reminder) => {
    if (!next || reminder.dueAt < next.dueAt) return reminder;
    return next;
  }, null);
}

function setActiveViewButton() {
  $$('#viewTabs button').forEach((button) => {
    const isActive = button.dataset.view === state.view;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
}

function renderList() {
  const list = $('#list');
  const items =
    state.view === 'done'
      ? doneReminders().sort((a, b) => (b.doneAt || b.dueAt) - (a.doneAt || a.dueAt))
      : activeReminders().sort((a, b) => a.dueAt - b.dueAt); // 按用户设定的执行时间升序

  if (!items.length) {
    list.innerHTML = emptyTemplate();
    return;
  }

  const now = Date.now();
  list.innerHTML = items.map((reminder) => cardTemplate(reminder, now)).join('');
}

function severityOf(reminder, now = Date.now()) {
  if (reminder.done) return { key: 'done', text: t('card.state.done') };

  const diff = reminder.dueAt - now;
  // 到点未完成：不显示任何计时，只用一句中性文案说明计划还没执行
  if (diff < 0) return { key: 'overdue', text: t('card.state.overdue') };
  if (diff < DAY) return { key: 'urgent', text: t('card.state.countdown', { clock: clockText(diff) }) };

  const days = calendarDayGap(reminder.dueAt, now);
  if (days <= 3) return { key: 'soon', text: t('card.state.daysLeft', { days }) };
  if (days <= 7) return { key: 'week', text: t('card.state.daysLeft', { days }) };
  if (days <= 30) return { key: 'month', text: t('card.state.daysLeft', { days }) };
  return { key: 'later', text: t('card.state.daysLeft', { days }) };
}

// 计划条右侧放大显示的剩余时间：24 小时内走秒表，其余按天；到点后不再计时
function countdownOf(reminder, now = Date.now()) {
  if (reminder.done) {
    return {
      kind: 'done',
      value: t('card.count.done'),
      unit: '',
      caption: t('card.count.doneCaption')
    };
  }

  const diff = reminder.dueAt - now;
  // 到点未完成不再计时：卡片上不出现任何会走的数字，状态交给名称前的三角与右上角绑带
  if (diff < 0) return { kind: 'overdue', value: '', unit: '', caption: '' };
  if (diff < DAY) {
    return { kind: 'clock', value: clockText(diff), unit: '', caption: t('card.caption.untilDue') };
  }

  const days = calendarDayGap(reminder.dueAt, now);
  if (days < 365) {
    return { kind: 'days', value: String(days), unit: raw('unit.day'), caption: t('card.caption.untilDue') };
  }
  return {
    kind: 'days',
    value: (days / 365).toFixed(1),
    unit: raw('unit.year'),
    caption: t('card.caption.untilDue')
  };
}

function countdownHtml(info) {
  if (!info.value) return '';
  return `<b>${escapeHtml(info.value)}</b>${info.unit ? `<i>${escapeHtml(info.unit)}</i>` : ''}`;
}

function cardTemplate(reminder, now) {
  const severity = severityOf(reminder, now);
  const countdown = countdownOf(reminder, now);
  // 卡片上只标重复规则：提前量不再显示（编辑器里设多少这里都不出现）
  const tags = [];
  if (reminder.repeat !== 'none') {
    tags.push(`<span class="tag repeat">${escapeHtml(repeatLabel(reminder.repeat))}</span>`);
  }

  // 到点未完成专用：名称前的叹号三角 + 右上角黄底黑字斜绑带（默认隐藏，由 .sev-overdue 控制显隐）
  const warnFlag = `<span class="warn-flag" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path class="wf-tri" d="M12 3.4 22.2 20.6H1.8z" /><path class="wf-mark" d="M12 9.2v5.4" /><circle class="wf-dot" cx="12" cy="17.4" r="1.15" /></svg>
        </span>`;
  // 到点未完成：右上角斜绑带只写一句“未执行”，卡片上不再出现任何计时数字
  const overdueRibbon = `<span class="overdue-ribbon">${escapeHtml(t('card.ribbon.overdue'))}</span>`;
  const note = reminder.note ? `<p class="card-note">${escapeHtml(reminder.note)}</p>` : '';
  const toggle = reminder.done
    ? `<button type="button" class="icon-btn done-btn" data-action="restore" title="${escapeHtml(
        t('card.restore')
      )}" aria-label="${escapeHtml(t('card.restoreAria'))}">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-4-4 4-4" /><path d="M5 10h8.5a5 5 0 010 10H11" /></svg>
       </button>`
    : `<button type="button" class="icon-btn done-btn" data-action="complete" title="${escapeHtml(
        t('card.complete')
      )}" aria-label="${escapeHtml(t('card.completeAria'))}">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.4 4.4L19 7.2" /></svg>
       </button>`;
  // 已完成是存档记录，只留恢复与删除，不再提供编辑
  const edit = reminder.done
    ? ''
    : `<button type="button" class="icon-btn edit-btn" data-action="edit" title="${escapeHtml(
        t('card.edit')
      )}" aria-label="${escapeHtml(t('card.editAria'))}">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19.4 8.6a2.1 2.1 0 00-3-3L5 17v3z" /><path d="M14.6 6.4l3 3" /></svg>
       </button>`;

  return `<article class="card sev-${severity.key}" data-id="${escapeHtml(reminder.id)}" data-due="${reminder.dueAt}" role="listitem">
      <div class="card-main">
        <h3 class="card-title">${warnFlag}<span class="title-text">${escapeHtml(reminder.title)}</span></h3>
        ${note}
        <div class="card-meta">
          <span class="when">${escapeHtml(formatDate(reminder.dueAt))}</span>
          ${tags.join('')}
        </div>
      </div>
      <div class="card-side">
        <div class="countdown${countdown.kind === 'clock' ? ' clock' : ''}" data-value="${escapeHtml(countdown.value)}">${countdownHtml(
    countdown
  )}</div>
        <span class="cd-caption">${escapeHtml(countdown.caption)}</span>
      </div>
      <div class="card-actions">
        ${toggle}
        ${edit}
        <button type="button" class="icon-btn delete-btn" data-action="delete" title="${escapeHtml(
          t('card.delete')
        )}" aria-label="${escapeHtml(t('card.deleteAria'))}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9.5 7V5h5v2M6.5 7l1 13h9l1-13" /></svg>
        </button>
      </div>
      ${overdueRibbon}
    </article>`;
}

function emptyTemplate() {
  if (state.view === 'done') {
    return `<div class="empty">
        <span class="empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M5 12.5l4.4 4.4L19 7.2" /></svg>
        </span>
        <h3>${escapeHtml(t('list.emptyDoneTitle'))}</h3>
        <p>${escapeHtml(t('list.emptyDoneBody'))}</p>
      </div>`;
  }
  return `<div class="empty">
      <span class="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /><path d="M12 7.6V12l3 1.9" /></svg>
      </span>
      <h3>${escapeHtml(t('list.emptyActiveTitle'))}</h3>
      <p>${escapeHtml(t('list.emptyActiveBody'))}</p>
      <button type="button" class="primary-btn" data-action="new">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        ${escapeHtml(t('list.emptyAdd'))}
      </button>
    </div>`;
}

function updateCounts() {
  $('#cntActive').textContent = String(activeReminders().length);
  $('#cntDone').textContent = String(doneReminders().length);
}

// 页脚的「清空」只在已完成视图里、且确实有记录时出现，离开视图就复位成未确认态
function syncClearButton() {
  const button = $('#btnClearDone');
  if (!button) return;
  const count = doneReminders().length;
  const visible = state.view === 'done' && count > 0;
  button.hidden = !visible;
  if (!visible) {
    resetClearButton();
    return;
  }
  if (button.dataset.confirmed !== '1') setClearLabel(t('footer.clear'));
}

function setClearLabel(text) {
  const label = $('#btnClearDoneLabel');
  if (label) label.textContent = text;
}

function resetClearButton() {
  clearTimeout(clearTimer);
  clearTimer = null;
  const button = $('#btnClearDone');
  if (!button) return;
  delete button.dataset.confirmed;
  button.classList.remove('confirming');
  setClearLabel(t('footer.clear'));
}

// 防呆：第一次点只变成确认态（4 秒后自动还原），再点一次才真的清空
function handleClearDone(button) {
  const count = doneReminders().length;
  if (!count) return;

  if (button.dataset.confirmed !== '1') {
    clearTimeout(clearTimer);
    button.dataset.confirmed = '1';
    button.classList.add('confirming');
    setClearLabel(t('footer.clearConfirm'));
    clearTimer = setTimeout(() => {
      clearTimer = null;
      resetClearButton();
    }, 4000);
    return;
  }

  resetClearButton();
  state.reminders = state.reminders.filter((item) => !item.done);
  render();
  persist(t('msg.cleared', { count }));
}

// 缩进后露在屏幕边缘的窄条：颜色跟随最近一项的时效（别把提醒闪烁的类名冲掉）
function updateEdgeIndicator(now = Date.now()) {
  const handle = $('#insetHandle');
  if (!handle) return;
  const next = nextActive();
  const severity = next ? severityOf(next, now) : { key: 'done', text: t('card.caption.none') };
  handle.classList.remove('sev-later', 'sev-month', 'sev-week', 'sev-soon', 'sev-urgent', 'sev-overdue', 'sev-done');
  handle.classList.add('inset-handle', `sev-${severity.key}`);
  handle.title = next
    ? t('card.insetNext', { state: severity.text })
    : t('inset.expandHint');
}

function tick() {
  if (!state.loaded) return;
  const now = Date.now();
  updateCards(now);
  updateEdgeIndicator(now);
}

function updateCards(now) {
  $$('#list .card[data-id]').forEach((card) => {
    const reminder = state.reminders.find((item) => item.id === card.dataset.id);
    if (!reminder) return;
    const severity = severityOf(reminder, now);
    card.classList.remove(
      'sev-later',
      'sev-month',
      'sev-week',
      'sev-soon',
      'sev-urgent',
      'sev-overdue',
      'sev-done'
    );
    card.classList.add(`sev-${severity.key}`);

    // 右侧倒计时每秒刷新，只在数值真的变化时改写 DOM
    const countdown = countdownOf(reminder, now);
    const holder = $('.countdown', card);
    if (holder && holder.dataset.value !== countdown.value) {
      holder.dataset.value = countdown.value;
      holder.innerHTML = countdownHtml(countdown);
      holder.classList.toggle('clock', countdown.kind === 'clock');
      const caption = $('.cd-caption', card);
      if (caption && caption.textContent !== countdown.caption) caption.textContent = countdown.caption;
    }
  });
}

// 右上角 X：关掉面板、只留状态栏（托盘）图标；点图标即可重新打开。
// 缩进只跟“用户把面板拖到屏幕边缘并松手”有关，所以这里不再碰缩进状态。
function closeWindow() {
  closePicker();
  closeAllOverlays();
  try {
    window.plannudge.hide();
  } catch (error) {
    toast(t('msg.hideFailed', { error: error.message }));
  }
}

// 提前提醒：把「数量 + 单位」换算成分钟（0 = 准时提醒）
function remindMinutesFromEditor() {
  const value = Number($('#fRemindValue').value);
  const unit = Number($('#fRemindUnit').value) || 1;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.max(Math.round(value) * unit, 0), MAX_REMIND_MIN);
}

// 「按执行时间」小按钮：数量是 0 时保持实心高亮，改成别的数就自动灭掉
function syncRemindOnTime() {
  const button = $('#btnRemindOnTime');
  if (!button) return;
  const onTime = remindMinutesFromEditor() === 0;
  button.classList.toggle('is-on', onTime);
  button.setAttribute('aria-pressed', onTime ? 'true' : 'false');
}

// 点一下就把提前量填 0：单位保持不动（0 乘任何单位都是 0），之后想改大只填数字即可
function bindRemindOnTime() {
  const button = $('#btnRemindOnTime');
  if (!button) return;
  button.addEventListener('click', () => {
    $('#fRemindValue').value = '0';
    $('#fRemindValue').dispatchEvent(new Event('input', { bubbles: true }));
    syncRemindOnTime();
  });
  $('#fRemindValue').addEventListener('input', syncRemindOnTime);
  $('#fRemindUnit').addEventListener('change', syncRemindOnTime);
}

// 提醒时间变了：这一轮提醒从头算（提前提醒、到点提醒都重新排）
function resetAlertProgress(reminder) {
  reminder.notifiedFor = null;
  reminder.overdueAlerted = false;
}

function openEditor(reminder = null) {
  closeAllOverlays();
  state.editingId = reminder ? reminder.id : null;
  $('#editorTitle').textContent = reminder ? t('editor.editTitle') : t('editor.newTitle');
  $('#editorError').hidden = true;

  const due = reminder ? reminder.dueAt : nextDefaultDue();
  $('#fTitle').value = reminder ? reminder.title : '';
  $('#fNote').value = reminder ? reminder.note : '';
  setEditorDue(due, { keepView: false });
  closePicker();
  $('#fRepeat').value = reminder ? reminder.repeat : 'none';

  // 提前提醒：把分钟数拆回「数量 + 单位」，默认提前 30 分钟
  const remind = remindParts(reminder ? reminder.remindBeforeMin : 30);
  $('#fRemindValue').value = String(remind.value);
  $('#fRemindUnit').value = String(remind.minutes);
  syncRemindOnTime();

  showOverlay('editorOverlay');
  setTimeout(() => {
    $('#fTitle').focus();
    $('#fTitle').select();
  }, 40);
}

function handleEditorSubmit(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const error = $('#editorError');
  const fail = (message) => {
    error.textContent = message;
    error.hidden = false;
  };

  const title = $('#fTitle').value.trim();
  if (!title) {
    fail(t('editor.errorTitle'));
    $('#fTitle').focus();
    return;
  }

  // 日期与时间由自绘选择器直接写进 state.editorDue，选中即生效
  const dueAt = state.editorDue;
  if (!Number.isFinite(dueAt) || dueAt <= 0) {
    fail(t('editor.errorDue'));
    openPicker();
    return;
  }

  const editingId = state.editingId;
  const payload = {
    title,
    note: $('#fNote').value.trim(),
    dueAt,
    remindBeforeMin: remindMinutesFromEditor(),
    repeat: $('#fRepeat').value
  };

  error.hidden = true;

  if (editingId) {
    const existing = state.reminders.find((item) => item.id === editingId);
    if (existing) {
      const scheduleChanged =
        existing.dueAt !== dueAt || existing.remindBeforeMin !== payload.remindBeforeMin;
      Object.assign(existing, payload);
      // 只有“执行时间 / 提前量”变了才重排提醒；单纯改名、改备注不碰提醒进度
      if (scheduleChanged) resetAlertProgress(existing);
    }
  } else {
    // seriesId 用来把重复计划的历次执行串成一条系列，完成记录靠它找回进行中的那条
    const id = createId();
    state.reminders.push({
      id,
      seriesId: id,
      ...payload,
      done: false,
      doneAt: null,
      createdAt: Date.now(),
      notifiedFor: null,
      overdueAlerted: false
    });
  }

  state.editingId = null;
  closeAllOverlays();
  render();
  persist(editingId ? t('msg.updated') : t('msg.added'));
}

function bindEvents() {
  $('#btnQuickAdd').addEventListener('click', () => openEditor());

  const clearButton = $('#btnClearDone');
  if (clearButton) clearButton.addEventListener('click', () => handleClearDone(clearButton));

  $('#list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.card');
    const id = card ? card.dataset.id : null;

    if (button.dataset.action === 'new') {
      openEditor();
      return;
    }
    if (!id) return;

    if (button.dataset.action === 'complete') completeReminder(id);
    else if (button.dataset.action === 'restore') restoreReminder(id);
    else if (button.dataset.action === 'edit') {
      // 已完成的记录只做存档，不允许再编辑
      const target = state.reminders.find((item) => item.id === id);
      if (target && !target.done) openEditor(target);
    } else if (button.dataset.action === 'delete') {
      handleDelete(button, id);
    }
  });

  $('#viewTabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-view]');
    if (!button) return;
    state.view = button.dataset.view === 'done' ? 'done' : 'active';
    render();
  });

  $$('.titlebar-actions [data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      if (action === 'settings') {
        openSettings();
      } else if (action === 'close') {
        closeWindow();
      }
    });
  });

  const insetHandle = $('#insetHandle');
  if (insetHandle) {
    insetHandle.addEventListener('click', () => {
      window.plannudge.setInset(false).catch(() => undefined);
    });
  }

  // 提醒框右上角 X：关闭提醒，同时让主进程停止状态栏 / 窄条闪烁（缩进进来的会缩回去）
  const closeAlertButton = $('#btnCloseAlert');
  if (closeAlertButton) closeAlertButton.addEventListener('click', () => closeAlert());

  $('#editorForm').addEventListener('submit', handleEditorSubmit);
  $('#fTitle').addEventListener('input', () => {
    $('#editorError').hidden = true;
  });
  bindRemindOnTime();
  bindDuePicker();

  // 点选择器外部收起面板（点日期 / 时间按钮由自身 toggle 处理）
  document.addEventListener('mousedown', (event) => {
    if (!picker.open) return;
    if (event.target.closest('#datePicker, #timePicker, #btnPickDate, #btnPickTime')) return;
    closePicker();
  });

  $$('[data-close]').forEach((button) => {
    button.addEventListener('click', () => closeOverlay(button.dataset.close));
  });

  $$('.overlay').forEach((overlay) => {
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) closeOverlay(overlay.id);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (picker.open) {
        closePicker();
        event.preventDefault();
        return;
      }
      const open = $$('.overlay').find((overlay) => !overlay.hidden);
      if (open) {
        closeOverlay(open.id);
        event.preventDefault();
        return;
      }
      if (state.alert) {
        closeAlert();
        event.preventDefault();
      }
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !$('#editorOverlay').hidden) {
      handleEditorSubmit(event);
    }
  });

  bindSettingsEvents();
  bindLegalLinks();
  bindUninstallLink();
}

function completeReminder(id) {
  const reminder = state.reminders.find((item) => item.id === id);
  if (!reminder) return;

  if (reminder.repeat === 'none') {
    reminder.done = true;
    reminder.doneAt = Date.now();
    render();
    persist(t('msg.completed'));
    return;
  }

  const now = Date.now();
  const seriesId = reminder.seriesId || reminder.id;
  // 重复计划：这一次执行在「已完成」里留一条记录，系列本身顺延到下一次
  const record = {
    id: createId(),
    seriesId,
    title: reminder.title,
    note: reminder.note,
    dueAt: reminder.dueAt,
    remindBeforeMin: reminder.remindBeforeMin,
    repeat: reminder.repeat,
    done: true,
    doneAt: now,
    createdAt: now,
    notifiedFor: null,
    overdueAlerted: false
  };

  let next = nextOccurrence(reminder.dueAt, reminder.repeat);
  let guard = 0;
  while (next <= now && guard < 500) {
    next = nextOccurrence(next, reminder.repeat);
    guard += 1;
  }
  reminder.seriesId = seriesId;
  reminder.dueAt = next;
  reminder.done = false;
  reminder.doneAt = null;
  resetAlertProgress(reminder);

  state.reminders.push(record);
  render();
  persist(t('msg.completedNext', { next: formatDate(next) }));
}

function restoreReminder(id) {
  const reminder = state.reminders.find((item) => item.id === id);
  if (!reminder) return;

  const seriesId = reminder.seriesId || reminder.id;
  // 重复计划的完成记录：恢复时覆盖回系列里那条进行中的计划，避免多出一条重复项
  const live = state.reminders.find(
    (item) => item.id !== reminder.id && !item.done && (item.seriesId || item.id) === seriesId
  );

  if (live) {
    live.title = reminder.title;
    live.note = reminder.note;
    live.dueAt = reminder.dueAt;
    live.remindBeforeMin = reminder.remindBeforeMin;
    live.repeat = reminder.repeat;
    live.done = false;
    live.doneAt = null;
    resetAlertProgress(live);
    state.reminders = state.reminders.filter((item) => item.id !== reminder.id);
    state.view = 'active';
    render();
    persist(t('msg.restoredOverwrite'));
    return;
  }

  reminder.done = false;
  reminder.doneAt = null;
  resetAlertProgress(reminder);
  state.view = 'active';
  render();
  persist(t('msg.restored'));
}

function handleDelete(button, id) {
  if (button.dataset.confirmed === '1') {
    clearTimeout(deleteTimer);
    deleteTimer = null;
    state.reminders = state.reminders.filter((item) => item.id !== id);
    render();
    persist(t('msg.deleted'));
    return;
  }

  clearTimeout(deleteTimer);
  renderList();
  const fresh = $(`#list .card[data-id="${CSS.escape(String(id))}"] .delete-btn`);
  if (!fresh) return;
  fresh.dataset.confirmed = '1';
  fresh.classList.add('confirming');
  fresh.textContent = t('card.confirm');

  deleteTimer = setTimeout(() => {
    deleteTimer = null;
    renderList();
  }, 3200);
}

let saveChain = Promise.resolve();

function persist(message) {
  const snapshot = state.reminders.map((item) => ({ ...item }));
  saveChain = saveChain
    .catch(() => undefined)
    .then(() => window.plannudge.saveReminders(snapshot))
    .then((saved) => {
      if (Array.isArray(saved)) state.reminders = saved;
      render();
      if (message) toast(message);
    })
    .catch((error) => {
      toast(t('msg.saveFailed', { error: error.message }));
      return reloadState();
    });
  return saveChain;
}

async function reloadState() {
  try {
    const snapshot = await window.plannudge.getState();
    state.reminders = Array.isArray(snapshot.reminders) ? snapshot.reminders : [];
    render();
  } catch (error) {
    toast(t('msg.reloadFailed', { error: error.message }));
  }
}

function openSettings() {
  closeAllOverlays();
  syncSettingsForm();
  showOverlay('settingsOverlay');
}

function showOverlay(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;
  overlay.hidden = false;
  document.body.classList.add('modal-open');
  notifyModalState();
}

function closeOverlay(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;
  overlay.hidden = true;
  closePicker();
  if (id === 'editorOverlay') {
    $('#editorError').hidden = true;
    state.editingId = null;
  }
  const stillOpen = $$('.overlay').some((item) => !item.hidden);
  document.body.classList.toggle('modal-open', stillOpen);
  notifyModalState();
}

function closeAllOverlays() {
  $$('.overlay').forEach((overlay) => {
    overlay.hidden = true;
  });
  closePicker();
  state.editingId = null;
  $('#editorError').hidden = true;
  document.body.classList.remove('modal-open');
  notifyModalState();
}

// 弹窗打开时主进程不会让面板自动缩进
function notifyModalState() {
  const open = $$('.overlay').some((overlay) => !overlay.hidden);
  if (state.modalOpen === open) return;
  state.modalOpen = open;
  try {
    window.plannudge.setModalOpen(open);
  } catch (error) {
    // 旧版主进程没有该通道时静默忽略
  }
}

function toast(message) {
  const element = $('#toast');
  if (!element) return;
  element.textContent = String(message);
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    element.hidden = true;
  }, 2600);
}

function bindSettingsEvents() {
  $('#setAutoHide').addEventListener('change', (event) => {
    toggleSetting({ autoHide: event.target.checked });
  });
  $('#setSound').addEventListener('change', (event) => {
    toggleSetting({ sound: event.target.checked });
  });
  $('#setAutoLaunch').addEventListener('change', (event) => {
    toggleSetting({ autoLaunch: event.target.checked });
  });
}

// 设置里的法律信息入口：打开主进程的离线阅读窗口（EULA / 隐私 / 第三方 / 商标 / MIT）
function bindLegalLinks() {
  $$('#settingsOverlay [data-legal]').forEach((link) => {
    const open = () => {
      try {
        window.plannudge.openLegal(link.dataset.legal);
      } catch (error) {
        // 旧版主进程没有该通道时静默忽略
      }
    };
    link.addEventListener('click', (event) => {
      event.preventDefault();
      open();
    });
    link.addEventListener('keydown', (event) => {
      // <a role="button"> 需要自己补键盘行为：Enter / 空格都算点击
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      open();
    });
  });
}

// 设置里的「卸载」入口：主进程弹确认框（保留 / 删除数据）再启动 NSIS 卸载程序
function bindUninstallLink() {
  const link = $('#btnUninstall');
  if (!link) return;
  const run = () => {
    try {
      window.plannudge.uninstall();
    } catch (error) {
      // 旧版主进程没有该通道时静默忽略
    }
  };
  link.addEventListener('click', (event) => {
    event.preventDefault();
    run();
  });
  link.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    run();
  });
}

async function toggleSetting(patch) {
  try {
    const settings = await window.plannudge.updateSettings(patch);
    if (settings) state.settings = { ...state.settings, ...settings };
  } catch (error) {
    toast(t('msg.settingsFailed', { error: error.message }));
  }
  syncSettingsForm();
}

function syncSettingsForm() {
  const settings = state.settings || {};
  $('#setAutoHide').checked = settings.autoHide !== false;
  $('#setSound').checked = settings.sound !== false;
  $('#setAutoLaunch').checked = Boolean(settings.autoLaunch);
  $('#setAutoLaunch').disabled = !state.canAutoLaunch;
  $('#autoLaunchNote').hidden = state.canAutoLaunch;
  const uninstallBlock = $('#uninstallBlock');
  if (uninstallBlock) uninstallBlock.hidden = !state.canUninstall;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  return `${pad(hours)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

// 距执行天数：按「日历日」相减（今天 0 点 → 执行日 0 点），每天 0 点整跳一格。
// 28 号到点写「30 天」、29 号到点写「31 天」，不会因为两条的钟点相近被凑成同一个数。
function calendarDayGap(ts, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const target = new Date(ts);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - start.getTime()) / DAY);
}

// 卡片 / 提醒框里的执行时间：一直带年份（2026年12月5日 周六 17:00），不用猜是哪一年
function formatDate(ts) {
  const date = new Date(ts);
  const months = raw('date.months');
  const weekday = raw('date.weekdays')[date.getDay()];
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return t('date.full', {
    y: date.getFullYear(),
    m: months[date.getMonth()],
    mon: months[date.getMonth()],
    d: date.getDate(),
    weekday,
    time
  });
}

function repeatLabel(repeat) {
  if (repeat === 'daily') return t('repeat.daily');
  if (repeat === 'weekly') return t('repeat.weekly');
  if (repeat === 'monthly') return t('repeat.monthly');
  if (repeat === 'yearly') return t('repeat.yearly');
  return t('repeat.none');
}

// 把分钟数拆成「数量 + 单位」：能整除大单位就用大单位，编辑器里回填时用
function remindParts(totalMinutes) {
  const value = Math.max(0, Math.round(Number(totalMinutes) || 0));
  for (const unit of REMIND_UNITS) {
    if (value >= unit.minutes && value % unit.minutes === 0) {
      return { value: value / unit.minutes, unit: unit.label, minutes: unit.minutes };
    }
  }
  return { value, unit: raw('unit.minute'), minutes: 1 };
}

function truncate(text, length) {
  const value = String(text || '');
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// —— 执行日期 / 时间选择器 ——
// 日期和时间拆成两个独立面板：日历只负责挑日期，滚轮只负责挑时 / 分，点分钟即录入并收起

function setEditorDue(ts, options = {}) {
  const value = Number(ts);
  if (!Number.isFinite(value)) return;
  state.editorDue = value;
  if (!options.keepView) {
    const date = new Date(value);
    picker.viewYear = date.getFullYear();
    picker.viewMonth = date.getMonth();
  }
  renderDueFields();
  if (picker.open) renderPicker();
}

function dueDateText(ts) {
  const date = new Date(ts);
  const months = raw('date.months');
  const weekday = raw('date.weekdays')[date.getDay()];
  const monthDay = t('date.monthDay', {
    m: months[date.getMonth()],
    mon: months[date.getMonth()],
    d: date.getDate(),
    weekday
  });
  const now = new Date();
  if (date.getFullYear() === now.getFullYear()) return monthDay;
  return t('date.shortYear', { yy: pad(date.getFullYear() % 100), monthDay });
}

function dueRelativeText(ts) {
  const diff = ts - Date.now();
  if (diff < 0) return t('editor.relativePast');
  if (diff < 60000) return t('editor.relativeSoon');
  if (diff < HOUR) return t('editor.relativeMinutes', { n: Math.max(1, Math.round(diff / 60000)) });
  if (diff < DAY) {
    const hours = Math.floor(diff / HOUR);
    const minutes = Math.round((diff % HOUR) / 60000);
    return minutes
      ? t('editor.relativeHoursMinutes', { h: hours, m: minutes })
      : t('editor.relativeHours', { h: hours });
  }
  return t('editor.relativeDays', { n: calendarDayGap(ts) });
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function renderDueFields() {
  const ts = state.editorDue;
  const hasDue = Number.isFinite(ts) && ts > 0;
  $('#dueDateText').textContent = hasDue ? dueDateText(ts) : t('editor.datePlaceholder');
  $('#dueTimeText').textContent = hasDue ? toTimeInput(ts) : '--:--';
  const relative = $('#dueRelative');
  relative.textContent = hasDue ? dueRelativeText(ts) : '';
  relative.classList.toggle('is-past', hasDue && ts < Date.now());
}

function openPicker(side = 'date') {
  const panel = pickerPanel(side);
  if (!panel) return;
  if (!Number.isFinite(state.editorDue) || state.editorDue <= 0) setEditorDue(nextDefaultDue());
  const date = new Date(state.editorDue);
  picker.viewYear = date.getFullYear();
  picker.viewMonth = date.getMonth();
  picker.open = true;
  picker.side = side;
  // 同一时刻只展开一个面板：日期与时间互斥，不再共用一个大盒子
  $$('.due-panel').forEach((item) => {
    item.hidden = item !== panel;
  });
  renderPicker();
  syncPickerTriggers();
  panel.scrollIntoView({ block: 'nearest' });
}

function closePicker() {
  $$('.due-panel').forEach((item) => {
    item.hidden = true;
  });
  if (!picker.open) return;
  picker.open = false;
  syncPickerTriggers();
}

function togglePicker(side = 'date') {
  if (picker.open && picker.side === side) closePicker();
  else openPicker(side);
}

function pickerPanel(side) {
  return side === 'time' ? $('#timePicker') : $('#datePicker');
}

function syncPickerTriggers() {
  [
    ['#btnPickDate', 'date'],
    ['#btnPickTime', 'time']
  ].forEach(([selector, side]) => {
    const button = $(selector);
    if (!button) return;
    const active = picker.open && picker.side === side;
    // 只有当前展开的那一个面板才标记为 expanded，另一个保持收起
    button.setAttribute('aria-expanded', active ? 'true' : 'false');
    button.classList.toggle('is-open', active);
  });
}

function pickerMinutes(minute) {
  const list = [];
  for (let value = 0; value < 60; value += MINUTE_STEP) list.push(value);
  if (!list.includes(minute)) {
    list.push(minute);
    list.sort((a, b) => a - b);
  }
  return list;
}

function datePanelTemplate() {
  const selected = new Date(state.editorDue);
  const today = new Date();
  const first = new Date(picker.viewYear, picker.viewMonth, 1);
  const offset = (first.getDay() + 6) % 7; // 周一为一周起点
  const daysInMonth = new Date(picker.viewYear, picker.viewMonth + 1, 0).getDate();
  const cells = [];

  for (let index = 0; index < 42; index += 1) {
    const dayNumber = index - offset + 1;
    const date = new Date(picker.viewYear, picker.viewMonth, dayNumber);
    const classes = ['cal-day'];
    if (dayNumber < 1 || dayNumber > daysInMonth) classes.push('is-out');
    if (sameDay(date, selected)) classes.push('is-selected');
    if (sameDay(date, today)) classes.push('is-today');
    const current = classes.includes('is-selected') ? ' aria-current="date"' : '';
    cells.push(
      `<button type="button" class="${classes.join(' ')}" data-day="${date.getTime()}"${current}>${date.getDate()}</button>`
    );
  }

  return `
    <div class="due-panel-head">
      <button type="button" class="due-nav" data-month="-1" aria-label="${escapeHtml(t('editor.prevMonth'))}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6" /></svg>
      </button>
      <span class="due-month">${escapeHtml(
        t('editor.monthHeader', {
          y: picker.viewYear,
          m: picker.viewMonth + 1,
          mon: raw('date.months')[picker.viewMonth]
        })
      )}</span>
      <button type="button" class="due-nav" data-month="1" aria-label="${escapeHtml(t('editor.nextMonth'))}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6" /></svg>
      </button>
      <button type="button" class="due-quick" data-pick="today">${escapeHtml(t('editor.today'))}</button>
    </div>
    <div class="cal">
      <div class="cal-week">${WEEK_LABELS.map((label) => `<span>${label}</span>`).join('')}</div>
      <div class="cal-grid">${cells.join('')}</div>
    </div>
  `;
}

// 时间面板：只放时 / 分两列滚轮，和日历各占一个面板，互不干扰
function timePanelTemplate() {
  const selected = new Date(state.editorDue);

  const hours = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const active = hour === selected.getHours() ? ' is-active' : '';
    hours.push(`<button type="button" class="wheel-item${active}" data-wheel-hour="${hour}">${pad(hour)}</button>`);
  }

  const minutes = pickerMinutes(selected.getMinutes()).map((minute) => {
    const active = minute === selected.getMinutes() ? ' is-active' : '';
    return `<button type="button" class="wheel-item${active}" data-wheel-minute="${minute}">${pad(minute)}</button>`;
  });

  const padCell = '<span class="wheel-pad" aria-hidden="true"></span>';

  return `
    <div class="due-panel-head">
      <span class="due-caption">${escapeHtml(dueDateText(state.editorDue))}</span>
      <span class="due-current">${toTimeInput(state.editorDue)}</span>
    </div>
    <div class="time-wheels">
      <div class="wheel-col">
        <span class="wheel-unit">${escapeHtml(t('editor.hourUnit'))}</span>
        <div class="wheel" data-wheel="hour" role="listbox" aria-label="${escapeHtml(t('editor.hourAria'))}">${padCell}${hours.join('')}${padCell}</div>
      </div>
      <span class="time-colon" aria-hidden="true">:</span>
      <div class="wheel-col">
        <span class="wheel-unit">${escapeHtml(t('editor.minuteUnit'))}</span>
        <div class="wheel" data-wheel="minute" role="listbox" aria-label="${escapeHtml(t('editor.minuteAria'))}">${padCell}${minutes.join('')}${padCell}</div>
      </div>
    </div>
    <div class="due-panel-foot">
      <span class="due-hint">${escapeHtml(t('editor.wheelHint'))}</span>
    </div>
  `;
}

function renderPicker() {
  const panel = pickerPanel(picker.side);
  if (!panel) return;
  panel.innerHTML = picker.side === 'time' ? timePanelTemplate() : datePanelTemplate();
  if (picker.side === 'time') syncWheelScroll();
}

function syncWheelScroll() {
  const panel = pickerPanel(picker.side);
  if (!panel) return;
  $$('.wheel', panel).forEach((wheel) => {
    const active = wheel.querySelector('.wheel-item.is-active');
    if (!active) return;
    const pad = Math.max(0, (wheel.clientHeight - active.offsetHeight) / 2);
    wheel.querySelectorAll('.wheel-pad').forEach((el) => {
      el.style.height = `${pad}px`;
    });
    wheel.scrollTop = Math.max(0, active.offsetTop - pad);
  });
}

function shiftPickerMonth(step) {
  const next = new Date(picker.viewYear, picker.viewMonth + step, 1);
  picker.viewYear = next.getFullYear();
  picker.viewMonth = next.getMonth();
  renderPicker();
}

// 换日期时保留已选钟点，秒归零
function applyPickerDay(ts) {
  const date = new Date(ts);
  const current = new Date(state.editorDue);
  date.setHours(current.getHours(), current.getMinutes(), 0, 0);
  setEditorDue(date.getTime());
}

function bindDuePicker() {
  const dateTrigger = $('#btnPickDate');
  const timeTrigger = $('#btnPickTime');
  if (dateTrigger) dateTrigger.addEventListener('click', () => togglePicker('date'));
  if (timeTrigger) timeTrigger.addEventListener('click', () => togglePicker('time'));

  // 日期面板与时间面板各绑一套处理器：日历认日期，滚轮认时 / 分
  $$('.due-panel').forEach((panel) => {
    panel.addEventListener('click', onDuePanelClick);
    panel.addEventListener('keydown', onDuePanelKeydown);
  });
}

function onDuePanelClick(event) {
  const target = event.target.closest(
    '[data-month], [data-day], [data-wheel-hour], [data-wheel-minute], [data-pick]'
  );
  if (!target) return;
  event.preventDefault();

  if (target.dataset.month) {
    shiftPickerMonth(Number(target.dataset.month));
    return;
  }
  if (target.dataset.pick === 'today') {
    applyPickerDay(Date.now());
    finishPicker('date');
    return;
  }
  if (target.dataset.day) {
    // 点日期即完成：写入日期并收起面板，不再需要「完成」按钮
    applyPickerDay(Number(target.dataset.day));
    finishPicker('date');
    return;
  }
  if (target.dataset.wheelHour != null) {
    const date = new Date(state.editorDue);
    date.setHours(Number(target.dataset.wheelHour), date.getMinutes(), 0, 0);
    setEditorDue(date.getTime());
    return;
  }
  if (target.dataset.wheelMinute != null) {
    const date = new Date(state.editorDue);
    date.setMinutes(Number(target.dataset.wheelMinute), 0, 0);
    setEditorDue(date.getTime());
    // 时间选完立即录入并收起面板，不需要再点确认
    finishPicker('time');
  }
}

// 选完即收：收起面板并把焦点交回对应的触发按钮
function finishPicker(side) {
  closePicker();
  const trigger = side === 'time' ? $('#btnPickTime') : $('#btnPickDate');
  if (trigger) trigger.focus();
}

// 方向键在日期网格中移动选择
function onDuePanelKeydown(event) {
  const day = event.target.closest('.cal-day');
  if (!day) return;
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (!step) return;
  event.preventDefault();
  const next = new Date(Number(day.dataset.day));
  const current = new Date(state.editorDue);
  next.setHours(current.getHours(), current.getMinutes(), 0, 0);
  setEditorDue(next.getTime());
  const focusTarget = $(`#datePicker .cal-day[data-day="${next.getTime()}"]`);
  if (focusTarget) focusTarget.focus();
}

function toTimeInput(ts) {
  const date = new Date(ts);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nextDefaultDue() {
  const date = new Date(Date.now() + HOUR);
  date.setSeconds(0, 0);
  date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5);
  return date.getTime();
}

function nextOccurrence(ts, repeat) {
  const date = new Date(ts);
  if (repeat === 'daily') {
    date.setDate(date.getDate() + 1);
  } else if (repeat === 'weekly') {
    date.setDate(date.getDate() + 7);
  } else if (repeat === 'monthly') {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, daysInMonth));
  } else if (repeat === 'yearly') {
    // 每年：同月同日顺延一年；2 月 29 日遇到平年落到 2 月 28 日
    const month = date.getMonth();
    const day = date.getDate();
    date.setDate(1);
    date.setFullYear(date.getFullYear() + 1);
    date.setMonth(month);
    const daysInMonth = new Date(date.getFullYear(), month + 1, 0).getDate();
    date.setDate(Math.min(day, daysInMonth));
  } else {
    return ts + DAY;
  }
  return date.getTime();
}





