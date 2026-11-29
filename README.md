# PlanNudge

**A tiny reminder panel that sits on the edge of your Windows desktop and counts down to what's next.**

PlanNudge is deliberately not another todo app. There is no main window to open, no account, no
sync, no upsell. It is a frameless, always-on-top strip of cards: each card shows what is due,
how much time is left, and turns red as the deadline gets close. When the moment arrives — or a
few minutes before it — the panel nudges you, then goes back to being quiet.

- [Downloads](https://github.com/BluePod-CangXia/PlanNudge/releases/latest)
- [Website](https://bluepod.com.cn/plannudge.html) · [中文说明](#中文版--chinese-version)
- [Privacy](docs/PRIVACY.md) · [EULA](docs/EULA.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-0078d4.svg)](#system-requirements)
[![No network](https://img.shields.io/badge/network-none-brightgreen.svg)](docs/PRIVACY.md)
[![Made with Electron](https://img.shields.io/badge/built%20with-Electron-47848f.svg)](https://www.electronjs.org/)

> **Reminders can fail.** PlanNudge is a convenience tool, not an alarm system, a medical
> device or a system of record. Delivery depends on Windows, on the app running and on the
> machine being awake. For anything where missing a date causes real loss — payments,
> medication, flights, legal deadlines — set up an independent reminder as well. See
> [docs/EULA.md](docs/EULA.md) §4.

## What you get

- **Lives on the screen edge.** The panel opens docked to the right edge, always on top, and
  can be dragged anywhere; drop it on the left, right or top edge and it auto-hides into a
  thin 18 px strip tinted with the colour of the nearest plan. Hover the strip to bring it
  back; the strip's hit area is a few pixels wider than what you can see.
- **Sorted by when it is due, not by when you typed it.** Every card shows a live countdown
  once you are within 24 hours (`HH:MM:SS`, refreshed every second) and a calendar-day count
  otherwise — the number flips at midnight, never twice for two plans a few hours apart. Past
  365 days it switches to years.
- **Colour tells you how bad it is.** `overdue` (red, "not done" sash across the corner),
  `urgent` (24 h, red timer), `soon` (yellow, 3 days), `week` (7 days), `month` (30 days),
  `later` (blue), `done` (green, strikethrough).
- **Lead time in the unit you think in.** "Amount + unit": minutes, hours, days, weeks, months
  or years, from 5 minutes to 2 years, or `0` for "at the due time" via the one-click
  **at due time** chip. If the lead time lands in the past, the reminder fires at the due time
  instead of immediately when you save.
- **Exactly two nudges per plan.** One at the lead time, one when the due time passes without
  the plan being completed (the card then becomes "not done" and stays silent). Missed
  reminders from the last 24 hours (shutdown, sleep, lock screen) are replayed when the app
  starts, when the machine resumes, or when you unlock.
- **Nudges that do not hijack your desktop.** Instead of Windows toast notifications (which
  leave clutter in the notification centre), the whole tray icon blinks and a small reminder
  card appears just above the taskbar with the title, the due time and the countdown. Click it
  to open the panel; the matching card flashes three times so you know which one it is. The
  chime is a soft two-tone synthesised with the Web Audio API — not a sampled Windows sound —
  and can be switched off.
- **Recurring plans.** Daily / weekly / monthly / yearly. Completing a recurring plan keeps a
  record in **Done** and rolls the series to the next occurrence (Feb 29 falls back to Feb 28
  in non-leap years); restoring it overwrites the in-progress member instead of duplicating it.
- **Two-step destructive actions.** Deleting a plan and clearing the Done list both require a
  second click within a few seconds; nothing is wiped by a stray click.
- **A settings dialog with three switches.** Edge auto-hide, chime, launch at login. Under them
  sit the version number and a single muted, URL-style **About** link (10 px, dotted underline,
  72 % opacity) — the only entry in the footer, next to `bluepod.com.cn` (a real link that also
  serves as the copyright line) and one 10 px status line (*fully offline · no network calls · no
  ads · free forever*). Clicking **About** opens a separate, resizable reader on the privacy
  policy; three tabs there switch to the end-user licence agreement and to a page that stacks the
  MIT licence, the third-party notices and the trademark notice. Everything renders from the files
  bundled in `resources\legal\` — offline, with "show in folder" and a link to the same text on
  GitHub. The same entry is in the tray menu.
  Uninstalling deliberately lives outside the app (Start menu or Windows *Settings → Apps*), so
  the dialog only holds preferences.
- **Everything on your machine.** Plans live in `%APPDATA%\PlanNudge\data\store.json`, written
  atomically (temp file + rename). The app makes **no network requests at all** — no update
  check, no telemetry, no crash reporting.


## Install

1. Download `PlanNudge-<version>-Setup.exe` from
   [Releases](https://github.com/BluePod-CangXia/PlanNudge/releases/latest).
2. Run it. The installer is per-user (no administrator rights), lets you choose the folder, and
   creates two top-level Start menu shortcuts — **PlanNudge** and **Uninstall PlanNudge** — plus an
   optional desktop shortcut. Nothing sits in a sub-folder, so typing the app name in the Start menu
   finds it immediately.
3. Windows SmartScreen will show **"Windows protected your PC"** because the build is not
   signed with a commercial code-signing certificate. Choose *More info → Run anyway*, or
   verify the SHA-256 published with the release first. The exact command and the safety
   checklist are in [docs/INSTALL-AND-SAFETY.md](docs/INSTALL-AND-SAFETY.md).
4. Nothing is hidden behind a website: the installer shows the licence before it copies files,
   the same full texts (MIT licence, third-party notices, privacy policy, EULA, trademark
   notice) are placed in `resources\legal\` inside the install folder, and they can be read any
   time from **Settings → About** without a network connection.

The GitHub build is compiled with English as its interface language. The Chinese 中文版
installer on the website is the same program, built with Chinese as its interface language;
the language is fixed at build time, so to switch you install the other build. Both installers
share the same app id and data folder, so installing one over the other is an upgrade and
keeps your plans.

### Uninstall

Two entry points, both running the same NSIS uninstaller (program files, the two Start menu
shortcuts, the desktop shortcut and the uninstall registry entry are removed):

1. **Settings → Apps → Installed apps** → *PlanNudge* → *Uninstall*.
2. **Start menu → Uninstall PlanNudge**.

The app itself has no uninstall button: keeping removal in the two places Windows users already
look keeps the settings dialog to preferences only.

Plans in `%APPDATA%\PlanNudge\data\store.json` are **kept** on purpose, so a mistaken uninstall
does not destroy them; delete that folder yourself for a full reset. Details in
[docs/INSTALL-AND-SAFETY.md](docs/INSTALL-AND-SAFETY.md).

### System requirements

Windows 10 (64-bit, 1809 or newer) or Windows 11. No runtime, no .NET download, no WebView2
install — Electron is bundled. Roughly 200 MB of disk after installation.

## Build from source

```powershell
npm install
npm start            # run (Chinese UI when your Windows is Chinese, English otherwise)
npm run dev          # run with DevTools
npm run smoke        # end-to-end smoke test of the Chinese UI; exit code 0 = pass
npm run smoke:en     # compact smoke test of the English UI (fails on any CJK left in the DOM)
npm run pack         # unpacked build in dist/win-unpacked (Chinese)
npm run pack:en      # unpacked English build
npm run dist         # NSIS installer (Chinese UI)
npm run dist:en      # NSIS installer, English UI  -> dist/PlanNudge-<version>-Setup.exe
npm run dist:zh      # NSIS installer, Chinese UI  -> dist/PlanNudge-<version>-zh-CN-Setup.exe
npm run icons        # regenerate PNG/ICO assets from assets/logo.png
npm run licenses     # regenerate the RTF installer licence pages from build/license-*.txt
```

If the Electron binary cannot be downloaded because of a restricted network, use
`build\install-deps.ps1` and `build\fetch-electron.ps1` (they use the npmmirror mirror), and
set `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` before packaging.

There is exactly one dependency and it is a dev dependency: Electron. Everything else — the
store, the date picker, the tray, the reminder scheduler, the icon pipeline — is plain
JavaScript in this repository. `npm run smoke` drives the real app and asserts a few hundred
DOM conditions; it is the only regression net, so please keep it green
(see [CONTRIBUTING.md](CONTRIBUTING.md)).

### Project layout

```
src/
  main.js                main process: window, edge docking, tray, reminder scheduling,
                         notification card, IPC
  preload.js             minimal contextBridge API (window.plannudge)
  toast-preload.js       minimal API for the reminder card
  store.js               data model + atomic JSON persistence
  i18n/
    index.js             locale resolution (env -> build stamp -> OS locale -> Chinese)
    en.js / zh.js        every user-visible string, one flat dictionary per language
  renderer/
    index.html           panel, collapsed strip, editor, settings, alert box
    i18n.js              applies the dictionary to the static markup at boot
    styles.css           glass panel, per-severity card colours, strip, alert, animations
    renderer.js          rendering, countdown, forms, settings, chime
    toast.html/.css/.js  the reminder card shown above the taskbar
scripts/smoke.js         end-to-end smoke suite (--locale en | zh)
electron-builder.en.json English installer profile (productName, licence page, locale stamp)
electron-builder.zh.json Chinese installer profile
assets/                  bell artwork, generated icons
build/                   icon generation, installer licence page (RTF), packaging helpers
docs/                    privacy policy, EULA, install/safety notes, maintainer runbooks
```

## Data and privacy

- Data file: `%APPDATA%\PlanNudge\data\store.json` (plain JSON, atomic writes).
- Uninstalling keeps that folder on purpose; delete it yourself for a full reset.
- On first run, data from the older `DeskPlan` / `桌面计划提醒` folders is copied over if present.
- No network access, no notifications in the Windows notification centre, no clipboard or
  calendar access. Read the full [privacy policy](docs/PRIVACY.md).

## 中文版 / Chinese version

这是一个完全离线的 Windows 桌面提醒小工具：面板常驻屏幕边缘，卡片按执行时间排序，24 小时内
显示秒级倒计时，到点前和执行时间各提醒一次，数据只存在本机，程序不联网。

- **中文版下载（官网）**：<https://bluepod.com.cn/plannudge.html> — 软件栏中的「计划提醒」，免费下载
- 中文说明文档：[README.zh-CN.md](README.zh-CN.md) ·
  [隐私政策](docs/PRIVACY.zh-CN.md) · [最终用户许可协议](docs/EULA.zh-CN.md)
- 中文版与 GitHub 上的英文版是同一个程序，安装后可在设置里切换界面语言，两者数据目录相同，
  先装一个再装另一个属于升级/替换，不会共存两份。
- 反馈问题请提 issue，或通过官网的联系方式反馈。

## License

- Source code: **MIT** — see [LICENSE](LICENSE).
- The names "PlanNudge" / 「计划提醒」 and the bell artwork are **not** covered by the MIT
  License; see [TRADEMARK.md](TRADEMARK.md). If you publish a fork, rename it.
- Bundled third-party software (Electron, Chromium, Node.js) and its notices:
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- Security reports: [SECURITY.md](SECURITY.md) · Contributions: [CONTRIBUTING.md](CONTRIBUTING.md)
  · Changes: [CHANGELOG.md](CHANGELOG.md).

PlanNudge is free, now and later: no paid tier, no licence key, no telemetry-based upsell.
