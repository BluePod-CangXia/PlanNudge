# Contributing to PlanNudge

Thanks for taking the time to contribute. This is a small, offline Windows widget; the goal
is to keep it small, dependency-light and predictable.

## Before you start

- Read `README.md` (features and build commands) and `TRADEMARK.md` (you may not ship a fork
  under the PlanNudge name).
- For anything larger than a bug fix, open an issue first so we can agree on the approach.
- Security problems go through `SECURITY.md`, never through a public issue.

## Development setup

```powershell
npm install
npm start          # run the app
npm run dev        # run with --dev (DevTools and verbose logging)
npm run smoke      # end-to-end smoke test in a real Electron window; exit code 0 = pass
```

If the Electron binary cannot be downloaded, use the mirror scripts:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build\install-deps.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File build\fetch-electron.ps1
```

## Definition of done

A pull request is mergeable when all of the following are true:

1. `node --check` passes for every file you touched
   (`src/main.js`, `src/preload.js`, `src/store.js`, `src/renderer/*.js`).
2. `npm run smoke` exits with code 0 (Chinese UI). New visible behaviour should come with new
   assertions in the smoke suite (`src/main.js`, the `PLANNUDGE_SMOKE` block) — this project has
   no unit test runner, the smoke suite *is* the regression net.
3. `npm run smoke:en` exits with code 0 (English UI). It asserts that no CJK character is left in
   the rendered DOM, in `title`/`aria-label`/`placeholder` attributes, in the settings dialog.
   A new user-visible string is only "done" when it has an entry in both
   `src/i18n/en.js` and `src/i18n/zh.js`.
4. No new runtime dependency without a discussion. The app ships zero runtime dependencies
   besides Electron itself; that is a feature, not an accident.
5. No network calls, no telemetry, no analytics. Ever.

## Commit messages

Short imperative subject line, then a body explaining *why* when the change is not obvious:

```
fix: keep the countdown correct across a DST change

Math.ceil((due - now) / DAY) rounded 23h and 25h days to the same
number; switch to calendar-day differences so cards stop disagreeing
with the wall clock.
```

Prefixes in use: `feat:`, `fix:`, `docs:`, `build:`, `refactor:`, `test:`, `chore:`.

## Sign-off (DCO)

This project uses the Developer Certificate of Origin 1.1 instead of a CLA, so that
contributions stay usable under the MIT License and a future commercial license. Add a
sign-off line to every commit:

```
git commit -s -m "fix: ..."
```

which appends:

```
Signed-off-by: Your Name <you@example.com>
```

By signing off you certify that you wrote the code, or have the right to submit it under
this project's license.

## Translations

English is the primary language of the repository; Chinese is shipped in the same binary.
UI strings live in one place per language, so a translation change should only touch the
dictionary files plus, if the wording is asserted in the smoke suite, the corresponding
expectation.

## Reporting bugs

Use the bug report template and include:

- PlanNudge version (bottom of the settings dialog),
- Windows version,
- what you expected, what happened,
- a screenshot if it is a visual problem.
