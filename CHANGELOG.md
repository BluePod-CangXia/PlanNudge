# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- Optional in-app language switch (today the interface language is fixed per installer).

## [1.1.3] — 2026-11-29

### Changed

- **The whole *About* block is one hyperlink.** Both builds now show a single muted, URL-style
  *关于 / About* link in the settings footer — 10 px, 72 % opacity, dotted underline that turns
  solid on hover — and nothing else: no chips, no second row of per-document entries. Clicking it
  opens the offline reader window, where three tabs — *隐私政策 / 用户协议 / 开源许可与第三方组件*
  — switch between the privacy policy, the end-user licence agreement and one composite page that
  stacks `LICENSE`, `THIRD-PARTY-NOTICES.md` and `TRADEMARK.md` behind translated section headings.
  The files still ship verbatim in `resources\legal\`, so the MIT / BSD-3 obligations are untouched,
  and "show in folder" in the third tab still reveals the bundled originals.
- The muted status line under the link — *完全离线 · 不联网 · 无广告 · 永久免费* — drops to 10 px /
  70 % opacity along with it, so the footer reads as a footnote instead of a second section.
- The reader window, the tray entry *法律信息 / Legal* and the `legal:open` fallback all open on
  the privacy policy.

### Fixed

- **The Chinese build showed English text for three documents.** `thirdParty`, `trademark` and
  `license` were plain file names with no i18n keys, so the reader window titled those pages
  *Third-party notices* / *Trademark notice* / *MIT License* in the Chinese UI. Every reader string
  (window title, tabs, section headings, footer note) and the new About tooltip now come from
  `src/i18n/`.

### Removed

- Dead code left over from the 1.1.x redesigns, verified with a repository-wide usage scan:
  six unused dictionary entries (`app.name`, `editor.pickedToday`, `editor.pickedTomorrow`,
  `date.daysLeft`, `date.yearsLeft`, `main.defaultPlanTitle`), the never-called `plannudge.quit`
  bridge and its `app:quit` IPC handler, the nine `store.js` exports nothing consumed, and the two
  smoke assertions that counted the deleted `.legal-links` chips. No user-visible behaviour
  changes — `npm run smoke` and `npm run smoke:en` still pass.

## [1.1.2] — 2026-11-29

### Changed

- **Settings ends with an *About* row instead of a *Legal* block.** The heading is now
  *关于 / About*, the descriptive sentence under it is gone, and the five documents (EULA, privacy
  policy, third-party notices, trademark notice, MIT licence) are plain chips that open the offline
  reader window on the first click. Next to the heading sits **bluepod.com.cn** as a real link —
  one muted line that doubles as the copyright line (`版权所有 © bluepod.com.cn`). The whole block
  is deliberately smaller and fainter than the switches above it, and the chips dropped from 11.5 px
  to 11 px with tighter padding, so the footer reads like a footer instead of a second section.

### Fixed

- **The Start menu entry was invisible.** 1.1.1 tagged both shortcuts with
  `WinShell::SetLnkAUMI "…" "com.plannudge.app"`. Windows then merged the two links into a single
  AppUserModelID record whose cached display name was *Electron* (left over from development runs),
  so `shell:AppsFolder` — the list Start actually renders — contained neither *计划提醒* nor
  *PlanNudge* and searching either name returned nothing (measured 2026-11-29 on the user's PC:
  `Get-StartApps` reported one entry, `Electron | com.plannudge.app`). `build/installer-shared.nsh`
  no longer writes an AUMID: the app sets its own AppUserModelID at runtime, which is all the
  taskbar grouping needs, and the shortcuts stay ordinary links named after their files.
- **The shortcuts now live at the top level of the Start menu**, not inside a
  `PlanNudge 计划提醒` folder: *计划提醒* is one click away in *All apps* and matches the search
  box. Upgrading removes the old folder (its links and the directory itself), and the uninstaller
  deletes the two top-level links it created. Verified by clearing the shell's stale
  `UFH\SHC` / icon caches and restarting Explorer: `Get-StartApps` then listed
  `计划提醒` and `卸载 计划提醒` with the right targets.

## [1.1.1] — 2026-11-29

### Changed

- **The in-app uninstall entry is gone.** The settings dialog no longer ends with an *Uninstall*
  section, and the tray menu no longer carries *Uninstall PlanNudge…*. The `app:uninstall` IPC
  channel, the confirmation dialog and the "delete my plans as well?" prompt were removed with
  them — uninstalling now happens only through the Start menu shortcut or Windows
  *Settings → Apps*, the way every other Windows program is removed. Nothing else in the app was
  hidden: the legal section, the tray menu and the shortcuts stay where they were.
- **Settings typography reworked.** Switch titles are 12.5 px with 11 px descriptions, section
  titles and legal chips are one step larger, the version line uses tabular figures and the whole
  dialog has more line height and padding — at 125 % scaling the old 10 px hints were hard to read.

### Fixed

- **The Start menu folder could end up with only the uninstall shortcut.** electron-builder's
  `createStartMenuShortcut` builds the app shortcut on a fresh install but, on an update, only
  renames an existing link; the 1.0.x installs never had one, so upgrading to 1.1.0 left a folder
  containing just *卸载 计划提醒* (measured 2026-11-29). `build/installer-shared.nsh` now writes both
  links itself — *计划提醒* / *PlanNudge* plus the uninstall shortcut — with the same target, icon
  and AppUserModelID as the installer's own shortcut, so the folder always has a way to start the
  app.

## [1.1.0] — 2026-11-29

### Added

- **Uninstall from inside the app.** The settings dialog now ends with an *Uninstall* section
  and the tray menu has an *Uninstall PlanNudge…* entry (both hidden outside an installed
  build). They ask whether your plans should be deleted as well, then quit the app and hand
  over to the NSIS uninstaller a few seconds later, so the running `.exe` is not locked while
  it deletes itself.
- The installer now creates a **Start menu folder** (`PlanNudge` / `PlanNudge 计划提醒`)
  containing the app shortcut and a new **Uninstall** shortcut — implemented with
  `build/installer-shared.nsh` + `build/installer-zh.nsh` / `installer-en.nsh` through
  `nsis.include` and `nsis.menuCategory`. Typing "PlanNudge" in the Start menu now finds the
  app instead of nothing.
- Smoke assertions: the settings dialog still holds exactly one `<button>`, exposes the
  uninstall entry with the translated label, and hides it when no installed uninstaller exists.

### Fixed

- Docs claimed the app installs into `%LOCALAPPDATA%\Programs\PlanNudge`; the real folder comes
  from the package name and is `%LOCALAPPDATA%\Programs\plannudge` (README,
  docs/INSTALL-AND-SAFETY.md).

## [1.0.0] — 2026-11-28

### Added

- In-app legal layer: the settings dialog has a **Legal** section (EULA, privacy policy,
  third-party notices, trademark notice, MIT licence) and the tray menu carries the same entry.
  Each document opens in its own resizable, offline reader window that renders the copy bundled
  in `resources\legal\`; links are limited to `bluepod.com.cn` / the GitHub repository and open
  in the default browser. The installer licence page is unchanged and now points at
  Settings → Legal.
- `src/renderer/legal/` (reader page + styles + a dependency-free Markdown renderer) and
  `src/legal-preload.js`. New smoke assertions: the five legal links exist and are translated,
  the reader opens with the EULA (headings parsed, no raw `**` / `##` left), switching to the
  privacy policy renders its table, and the English build must never render the Chinese file.
- Bilingual interface: every user-visible string lives in `src/i18n/zh.js` / `src/i18n/en.js`;
  `npm run dist:en` produces the English installer, `npm run dist:zh` the Chinese one.
  `npm run smoke` covers the Chinese UI, `npm run smoke:en` fails if any CJK character is left
  in the English DOM.
- `LICENSE` (MIT), `THIRD-PARTY-NOTICES.md`, `TRADEMARK.md`, `SECURITY.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, plus `docs/PRIVACY`, `docs/EULA` (English and Chinese),
  `docs/INSTALL-AND-SAFETY`, `docs/ASSETS`, `docs/SETUP-GITHUB`, `docs/SETUP-WEBSITE`.
- Installer license page generated from `build/license-en.txt` / `build/license-zh.txt` by
  `npm run licenses` into `build/license-*.rtf` (RTF, not plain text: NSIS draws plain-text
  licence pages with the ANSI code page, which garbles Chinese); the licence and notices are
  also shipped into `resources\legal\` of the installed app.
- GitHub Actions: `ci.yml` (syntax, metadata, smoke) and `release.yml` (tag → installer +
  SHA-256 attached to the release).
- Packaging has a single source of truth: `electron-builder.en.json` and
  `electron-builder.zh.json` (`npm run dist` is an alias for `dist:zh`). `package.json` no
  longer carries a competing `build` block, so a build can never silently use stale settings.
- Release decision: installers ship **unsigned** (no code-signing certificate is purchased).
  Compensating controls: a SHA-256 file next to every release, the SmartScreen explanation in
  `docs/INSTALL-AND-SAFETY.md`, and the trade-off recorded in `docs/SETUP-WEBSITE.md` §5.
- Desktop widget that docks to the right edge of the screen, always on top, with a tray icon.
- Cards sorted by due time, showing a live `HH:MM:SS` countdown within 24 hours and a
  calendar-day count elsewhere; colour-coded severity (overdue / urgent / soon / month /
  later / done).
- Custom date picker (Monday-first calendar) and a separate hour/minute wheel; no native
  `<input type="date">`.
- Lead-time reminder written as "amount + unit" (minutes, hours, days, weeks, months, years;
  `0` = remind at the due time) with a one-click "at due time" chip.
- Two reminders per plan: one at the lead time, one when the due time passes without the plan
  being completed ("not done" state), after which it stays silent. Missed reminders within
  the last 24 hours are replayed on app start, unlock, or resume from sleep.
- Custom reminder card above the taskbar plus a blinking tray icon; no Electron system
  notifications, so nothing is left in the Windows notification centre.
- Repeat rules (daily / weekly / monthly / yearly, with Feb 29 → Feb 28 fallback), complete
  and restore, two-step delete confirmation, "clear completed" behind a two-step
  confirmation.
- Edge auto-hide on the left / right / top screen edges (18 px strip), hover-to-reveal,
  drag-to-snap, and a reset-position command in the tray menu.
- Settings: edge auto-hide, chime, launch at login. Everything is stored locally in
  `%APPDATA%\PlanNudge\data\store.json`; the app makes no network requests.
- NSIS installer (custom install directory, desktop and start-menu shortcuts).
- End-to-end smoke suite (`npm run smoke`) that drives a real Electron window and asserts
  ~200 DOM/behaviour conditions, with optional screenshots via `PLANNUDGE_SMOKE_SHOT`.
