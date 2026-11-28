'use strict';

const { spawn } = require('node:child_process');
const electron = require('electron');

const child = spawn(electron, ['.'], {
  env: { ...process.env, PLANNUDGE_SMOKE: '1' },
  stdio: 'inherit',
  windowsHide: false
});

const timeout = setTimeout(() => {
  console.error('[smoke] 超时：应用未在 60 秒内结束');
  child.kill();
  process.exit(1);
}, 60000);

child.on('exit', (code) => {
  clearTimeout(timeout);
  process.exit(code === 0 ? 0 : 1);
});

child.on('error', (error) => {
  clearTimeout(timeout);
  console.error('[smoke] 启动 Electron 失败：', error.message);
  process.exit(1);
});
