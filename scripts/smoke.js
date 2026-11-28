'use strict';

const { spawn } = require('node:child_process');
const electron = require('electron');

// `npm run smoke` runs the Chinese UI (the suite asserts Chinese labels).
// `npm run smoke:en` / `--locale en` runs the compact English check instead.
const args = process.argv.slice(2);
const flagIndex = args.indexOf('--locale');
const locale = flagIndex >= 0 ? args[flagIndex + 1] : process.env.PLANNUDGE_LOCALE;

const env = { ...process.env, PLANNUDGE_SMOKE: '1' };
if (locale) env.PLANNUDGE_LOCALE = locale;

const child = spawn(electron, ['.'], {
  env,
  stdio: 'inherit',
  windowsHide: false
});

const timeout = setTimeout(() => {
  console.error('[smoke] timeout: the app did not exit within 60 seconds');
  child.kill();
  process.exit(1);
}, 60000);

child.on('exit', (code) => {
  clearTimeout(timeout);
  process.exit(code === 0 ? 0 : 1);
});

child.on('error', (error) => {
  clearTimeout(timeout);
  console.error('[smoke] could not start Electron:', error.message);
  process.exit(1);
});

