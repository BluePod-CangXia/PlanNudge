'use strict';

// 法律信息阅读窗口的桥：只做四件事——取语言包、读一份随包文档、在文件夹中显示、打开官网 / 仓库链接。
// 窗口是 sandbox + contextIsolation，渲染层拿不到 fs，文档内容一律由主进程读好再传过来。

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('plannudgeLegal', {
  i18n: ipcRenderer.sendSync('i18n:payload') || { locale: 'zh', strings: {} },
  read: (key) => ipcRenderer.invoke('legal:read', key),
  reveal: (key) => ipcRenderer.invoke('legal:reveal', key),
  openSite: (url) => ipcRenderer.send('legal:open-site', url),
  close: () => ipcRenderer.send('legal:close'),
  onShow: (callback) => subscribe('legal:show', callback)
});
