'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// 任务栏图标上方的小提醒卡：只做三件事——收内容、打开面板、关闭提示
contextBridge.exposeInMainWorld('plannudgeToast', {
  i18n: ipcRenderer.sendSync('i18n:payload') || { locale: 'zh', strings: {} },
  onShow: (callback) => subscribe('toast:show', callback),
  open: () => ipcRenderer.send('toast:open'),
  close: () => ipcRenderer.send('toast:close')
});
