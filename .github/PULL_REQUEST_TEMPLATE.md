## What does this change?

<!-- One or two sentences. Link the issue it closes, e.g. "Closes #12". -->

## Why?

<!-- The problem being solved, not the implementation. -->

## Checklist

- [ ] `node --check` passes for every file I touched
- [ ] `npm run smoke` exits with code 0
- [ ] The smoke suite still passes in both languages (`PLANNUDGE_LOCALE=en` and `zh`) — required once the i18n layer exists
- [ ] No new runtime dependency, no network call, no telemetry
- [ ] User-visible strings exist in every supported language
- [ ] If I changed artwork: `docs/ASSETS.md` records its licence and origin
- [ ] Commits are signed off (`git commit -s`, DCO 1.1)

## Screenshots / screen recording

<!-- Before / after for any visual change. -->
