# Privacy Policy — PlanNudge

**Last updated: 2026-11-28 · Applies to: PlanNudge 1.0.0 and later (Windows desktop)**

## 1. Summary

PlanNudge does **not** collect, transmit, sell, or share any personal data. It has no
account system, no telemetry, no analytics, no crash reporting, and it makes **no network
requests at all**. Everything you type stays in a JSON file on your own computer.

## 2. What the app stores on your device

| Data | Where | Why |
| --- | --- | --- |
| Plan title, note, due time, repeat rule, lead time, completion state, reminder progress | `%APPDATA%\PlanNudge\data\store.json` | So your plans survive a restart |
| Window position and size, edge auto-hide state | same file | So the panel reopens where you left it |
| The three settings (edge auto-hide, chime, launch at login) | same file | To remember your choices |

The file is plain, unencrypted JSON — it has to be readable to survive a crash. Please treat
it as you would any personal file: on a shared computer, anyone with access to your Windows
account can read it. You can open the folder at any time from the tray menu
("Open data folder") and delete or back it up yourself.

**No sensitive data is read from your system.** The app does not read your clipboard, your
calendar, your contacts, your files, your location, or your typing.

## 3. System-level changes the app makes

1. **Launch at login** (optional, off unless you turn it on): writes one entry to
   `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run`. Turning the setting off
   removes it.
2. **Installer** (NSIS): writes the usual uninstall entry to the registry, and creates the
   shortcuts you choose (desktop / start menu).
3. **Always-on-top window** and a **system tray icon**: no data involved.

The app never requests administrator rights and never installs a service or a driver.

## 4. Network

There is no HTTP client in the application code. The app does not check for updates, does not
ping a server on start, and does not resolve any domain. Consequence: **no IP address, device
identifier or usage pattern leaves your machine through this app.**

Optional future features that would require the network (e.g. an update check) will be
opt-in, documented in this file first, and will never be enabled silently.

## 5. Data you delete

- "Delete plan" removes the plan from `store.json` immediately.
- "Clear completed" removes the finished records after a two-step confirmation.
- Uninstalling the app **keeps** `%APPDATA%\PlanNudge\` on purpose, so that an accidental
  uninstall does not destroy your plans. To remove everything:
  1. Uninstall PlanNudge from Windows Settings → Apps;
  2. delete the folder `%APPDATA%\PlanNudge`.

## 6. Children

The app is a general-purpose reminder tool and is not directed at children. Since no data is
collected, no special children's data protection rules apply.

## 7. Your rights

Because the maintainer never receives your data, there is nothing to export or erase on our
side. You exercise every right (access, rectification, erasure, portability) directly on
`store.json` — it is your file.

## 8. Website

This policy covers the **application only**. The download page at
<https://bluepod.com.cn/plannudge.html> is a normal website: if the server keeps access logs (IP address,
user agent) to operate and secure the site, that processing is described in the website's own
privacy notice and is limited to what the hosting provider requires. Downloading the installer
does not require an account and does not create a profile.

## 9. Changes

If a future version ever needs to process data differently, this document will be updated
before that version is released, the change will be listed in `CHANGELOG.md`, and — where
consent is required by law — the feature will be opt-in.

## 10. Contact

Questions about this policy: open an issue at
<https://github.com/BluePod-CangXia/PlanNudge/issues> or use the contact form on
<https://bluepod.com.cn/plannudge.html>.
