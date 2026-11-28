'use strict';

// Minimal, dependency-free localisation layer.
//
// The language of a build is resolved once, in this order:
//   1. `PLANNUDGE_LOCALE` (used by the smoke suite and by both packaging profiles)
//   2. the `planNudgeLocale` field stamped into package.json by electron-builder
//      (`build.extraMetadata.planNudgeLocale`) — this is what makes an installed copy
//      English or Chinese by default
//   3. the operating system locale, so `npm start` feels native during development
//   4. Chinese, the language the app was written in
//
// Renderers are sandboxed, so they do not require this module directly: the preload script
// asks the main process for `{ locale, strings }` over a synchronous IPC call and exposes
// that plain object on `window.plannudge.i18n`.

const zh = require('./zh');
const en = require('./en');

const DICTS = { zh, en };
const FALLBACK = 'en';

function normalize(value) {
  return /^zh/i.test(String(value == null ? '' : value)) ? 'zh' : 'en';
}

function stampedLocale() {
  try {
    const pkg = require('../../package.json');
    const value = pkg.planNudgeLocale || (pkg.build && pkg.build.planNudgeLocale);
    return value ? String(value) : '';
  } catch (error) {
    return '';
  }
}

let current = '';

function resolve(appLocale) {
  const fromEnv = process.env.PLANNUDGE_LOCALE;
  if (fromEnv) return normalize(fromEnv);
  const stamped = stampedLocale();
  if (stamped) return normalize(stamped);
  if (appLocale) return normalize(appLocale);
  return 'zh';
}

function setLocale(value) {
  current = normalize(value);
  return current;
}

function getLocale() {
  if (!current) current = resolve();
  return current;
}

function dict(locale) {
  return DICTS[locale || getLocale()] || DICTS[FALLBACK];
}

function raw(key, locale) {
  const table = dict(locale);
  if (table[key] !== undefined) return table[key];
  const fallback = DICTS[FALLBACK];
  return fallback[key] !== undefined ? fallback[key] : key;
}

function fill(template, params) {
  if (typeof template !== 'string' || !params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    params[name] === undefined || params[name] === null ? match : String(params[name])
  );
}

function t(key, params, locale) {
  return fill(raw(key, locale), params);
}

// Plain serialisable payload for the renderer through the preload bridge.
function payload(locale) {
  const target = locale || getLocale();
  return { locale: target, strings: dict(target) };
}

module.exports = {
  LOCALES: Object.keys(DICTS),
  normalize,
  resolve,
  setLocale,
  getLocale,
  dict,
  raw,
  t,
  payload
};
