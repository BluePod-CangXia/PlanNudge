# Security policy

## Supported versions

PlanNudge is a small desktop widget that runs fully offline. Only the latest GitHub release
receives fixes.

| Version | Supported |
| --- | --- |
| 1.0.x (latest release) | ✅ |
| Older releases | ❌ — please upgrade |

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private reporting channel:

1. Open <https://github.com/BluePod-CangXia/PlanNudge/security/advisories/new>
2. Describe the issue, the version, and the steps to reproduce.
3. If the report is about the installer or a supply-chain problem, include the SHA-256 of
   the file you tested (Windows: `Get-FileHash .\PlanNudge-<version>-Setup.exe -Algorithm SHA256`).

You can expect:

- an acknowledgement within **7 days**,
- a status update within **30 days**,
- credit in the release notes if you want it.

## Scope

In scope:

- Remote code execution, privilege escalation, or sandbox escape reachable from the UI.
- Ways to make the app read or write files outside its own data directory
  (`%APPDATA%\PlanNudge\`) or the folder the user explicitly opens.
- Ways to make the app contact the network — the product claims to make **zero** network
  requests, so any request is a bug *and* a security report.
- Tampered release artifacts (mismatching SHA-256, unexpected files in the installer).

Out of scope:

- Missing code signing / SmartScreen "unknown publisher" warnings (known limitation, tracked
  in `docs/INSTALL-AND-SAFETY.md`).
- Antivirus false positives on an unsigned Electron build — report them to the vendor and
  mention them in an issue so they can be added to the allow-list checklist.
- Vulnerabilities in Chromium or Node.js itself: report them upstream to the Electron
  project; we will pick up the fixed Electron version.
- Anything that requires an attacker to already have full control of the machine or the
  user's Windows account.

## Dependency updates

Electron is the only runtime dependency. Chromium security fixes arrive by bumping the
`electron` devDependency and publishing a new release; Dependabot is enabled on this
repository for that purpose.
