'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('plannudge', {
  // Localisation payload ({ locale, strings }) resolved once by the main process. The
  // synchronous call is fine here: it happens once, before the first render.
  i18n: ipcRenderer.sendSync('i18n:payload') || { locale: 'zh', strings: {} },
  getState: () => ipcRenderer.invoke('app:get-state'),
  saveReminders: (list) => ipcRenderer.invoke('reminders:save', list),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setInset: (value) => ipcRenderer.invoke('window:set-inset', value),
  setModalOpen: (open) => ipcRenderer.send('ui:modal', open),
  // 设置里的「关于」入口：主进程打开独立的离线阅读窗口（文档读 resources\legal\）
  openLegal: (key) => ipcRenderer.send('legal:open', key),
  // 「关于」里那行官网 / 版权：交给主进程的 allowlist，在默认浏览器里打开
  openSite: (url) => ipcRenderer.send('legal:open-site', url),
  closeAlert: () => ipcRenderer.send('alert:close'),
  hide: () => ipcRenderer.send('window:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  onInset: (callback) => subscribe('window:inset', callback),
  onReminders: (callback) => subscribe('reminders:changed', callback),
  onFocusReminder: (callback) => subscribe('focus-reminder', callback),
  onFlashReminder: (callback) => subscribe('flash-reminder', callback),
  onAlert: (callback) => subscribe('alert:show', callback),
  onAlerting: (callback) => subscribe('alert:blink', callback),
  onChime: (callback) => subscribe('alert:chime', callback),
  onNewReminder: (callback) => subscribe('ui:new', callback)
});
