'use strict';

// Renderer-side localisation helper.
//
// The sandboxed preload script hands the active language over as a plain object
// (`window.plannudge.i18n = { locale, strings }`), resolved once by the main process.
// This file turns that dictionary into a `t()` function and applies the strings to the
// static markup of index.html at boot, so that both the Chinese and the English build show
// the right labels without duplicating the HTML.

(function () {
  const bridge = (window.plannudge && window.plannudge.i18n) || { locale: 'zh', strings: {} };
  const locale = bridge.locale === 'zh' ? 'zh' : 'en';
  const strings = bridge.strings || {};

  function raw(key) {
    if (strings[key] !== undefined) return strings[key];
    return key;
  }

  function fill(template, params) {
    if (typeof template !== 'string' || !params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) =>
      params[name] === undefined || params[name] === null ? match : String(params[name])
    );
  }

  function t(key, params) {
    return fill(raw(key), params);
  }

  // Replaces the label text of an element that also contains child elements
  // (e.g. a tab button holding a counter pill), keeping the children untouched.
  // Prefers the first text node that actually carries text, because markup like
  // `<button><svg/>Label</button>` has a whitespace-only node before the icon.
  function setLeadingText(el, text) {
    if (!el) return;
    const nodes = Array.prototype.slice
      .call(el.childNodes)
      .filter((node) => node.nodeType === 3);
    const target = nodes.find((node) => node.nodeValue.trim() !== '') || nodes[nodes.length - 1];
    if (target) {
      const trailing = /\s$/.test(target.nodeValue) ? ' ' : '';
      target.nodeValue = text + trailing;
      return;
    }
    el.insertBefore(document.createTextNode(text + ' '), el.firstChild);
  }

  function setAttrs(el, attrs) {
    if (!el) return;
    Object.keys(attrs).forEach((name) => {
      if (attrs[name] === undefined) return;
      el.setAttribute(name, attrs[name]);
    });
  }

  function labelOf(input) {
    return input ? input.closest('.field, .switch-line') : null;
  }

  function applyStaticText() {
    const $ = (selector) => document.querySelector(selector);
    const $$ = (selector) => Array.prototype.slice.call(document.querySelectorAll(selector));

    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title = t('app.title');

    setAttrs($('#insetHandle'), { title: t('inset.expandHint') });
    setAttrs($('#panel'), { 'aria-label': t('panel.aria') });

    setLeadingText($('#titlebar .brand-text h1'), t('app.title'));
    setAttrs($('[data-action="settings"]'), {
      title: t('header.settings'),
      'aria-label': t('header.settings')
    });
    setAttrs($('[data-action="close"]'), {
      title: t('header.close'),
      'aria-label': t('header.closeAria')
    });

    setLeadingText($('#viewTabs [data-view="active"]'), t('view.active'));
    setLeadingText($('#viewTabs [data-view="done"]'), t('view.done'));

    const clearLabel = $('#btnClearDoneLabel');
    if (clearLabel) clearLabel.textContent = t('footer.clear');
    setLeadingText($('#btnQuickAdd'), t('footer.newPlan'));

    $('#editorTitle').textContent = t('editor.newTitle');
    setAttrs($('#editorOverlay .modal-head [data-close]'), { 'aria-label': t('common.close') });

    const titleInput = $('#fTitle');
    const titleLabel = labelOf(titleInput);
    if (titleLabel) setLeadingText(titleLabel.querySelector('.field-label'), t('editor.titleLabel'));
    setAttrs(titleInput, { placeholder: t('editor.titlePlaceholder') });

    const noteInput = $('#fNote');
    const noteLabel = labelOf(noteInput);
    if (noteLabel) setLeadingText(noteLabel.querySelector('.field-label'), t('editor.noteLabel'));
    setAttrs(noteInput, { placeholder: t('editor.notePlaceholder') });

    setLeadingText($('.when-date .field-label'), t('editor.dateLabel'));
    setAttrs($('#btnPickDate'), { title: t('editor.datePick') });
    setAttrs($('#datePicker'), { 'aria-label': t('editor.datePick') });
    $('#dueDateText').textContent = t('editor.datePlaceholder');

    setLeadingText($('.when-time .field-label'), t('editor.timeLabel'));
    setAttrs($('#btnPickTime'), { title: t('editor.timePick') });
    setAttrs($('#timePicker'), { 'aria-label': t('editor.timePick') });

    setLeadingText($('.remind-field .field-label'), t('editor.remindLabel'));
    const onTimeBtn = $('#btnRemindOnTime');
    if (onTimeBtn) {
      onTimeBtn.textContent = t('editor.remindOnTime');
      onTimeBtn.setAttribute('title', t('editor.remindOnTimeHint'));
    }
    setAttrs($('#fRemindValue'), { 'aria-label': t('editor.remindValueAria') });
    setAttrs($('#fRemindUnit'), { 'aria-label': t('editor.remindUnitAria') });

    const unitKeys = {
      1: 'unit.minute',
      60: 'unit.hour',
      1440: 'unit.day',
      10080: 'unit.week',
      43200: 'unit.month',
      525600: 'unit.year'
    };
    $$('#fRemindUnit option').forEach((option) => {
      const key = unitKeys[option.value];
      if (key) option.textContent = t(key);
    });

    const repeatSelect = $('#fRepeat');
    const repeatLabel = labelOf(repeatSelect);
    if (repeatLabel) setLeadingText(repeatLabel.querySelector('.field-label'), t('editor.repeatLabel'));
    $$('#fRepeat option').forEach((option) => {
      option.textContent = t('repeat.' + option.value);
    });

    $('#editorOverlay .modal-foot [data-close]').textContent = t('editor.cancel');
    $('#btnSave').textContent = t('editor.save');

    $('#settingsTitle').textContent = t('settings.title');
    setAttrs($('#settingsOverlay .modal-head [data-close]'), { 'aria-label': t('common.close') });

    const switches = [
      ['#setAutoHide', 'settings.autoHide', 'settings.autoHideHint'],
      ['#setSound', 'settings.sound', 'settings.soundHint'],
      ['#setAutoLaunch', 'settings.autoLaunch', 'settings.autoLaunchHint']
    ];
    switches.forEach((item) => {
      const input = $(item[0]);
      const line = labelOf(input);
      if (!line) return;
      const strong = line.querySelector('strong');
      const small = line.querySelector('small');
      if (strong) strong.textContent = t(item[1]);
      if (small) small.textContent = t(item[2]);
    });
    $('#autoLaunchNote').textContent = t('settings.autoLaunchNote');

    // 设置里的法律信息分区（入口打开独立的离线阅读窗口）
    $('#legalTitle').textContent = t('settings.legalTitle');
    $('#legalSub').textContent = t('settings.legalHint');
    $$('#settingsOverlay [data-legal]').forEach((link) => {
      link.textContent = t('legal.' + link.dataset.legal);
    });

    // 卸载分区（只有安装版才显示，可见性由 syncSettingsForm 按 canUninstall 切换）
    $('#uninstallTitle').textContent = t('settings.uninstallTitle');
    $('#uninstallSub').textContent = t('settings.uninstallHint');
    $('#btnUninstall').textContent = t('settings.uninstall');

    setLeadingText($('.alert-chip'), t('alert.chip'));
    setAttrs($('#btnCloseAlert'), {
      title: t('alert.closeTitle'),
      'aria-label': t('alert.closeAria')
    });
    $('#alertTitle').textContent = t('alert.title');
  }

  window.I18N = {
    locale,
    strings,
    raw,
    t,
    setLeadingText,
    setAttrs,
    applyStaticText
  };
})();
