# Install and safety notes / 安装与安全说明

## English

### Why SmartScreen warns about this download

The installer is **not signed with a commercial code-signing certificate** (they cost roughly
¥1,000–2,000 per year and this project has no revenue). Windows therefore shows
"Windows protected your PC" for a file it has rarely seen before. That warning means *unknown
publisher*, not *known malware* — but you should never take that on faith. Verify the file
instead.

### Verify the download

Every release note contains the SHA-256 of the installer. Compare it with what you downloaded:

```powershell
Get-FileHash .\PlanNudge-1.1.0-Setup.exe -Algorithm SHA256 | Format-List
```

The printed hash must match the release note exactly. If it does not, delete the file and
download it again from <https://github.com/BluePod-CangXia/PlanNudge/releases/latest> or
<https://bluepod.com.cn/plannudge.html>. Never run a build from anywhere else.

### What the installer does

- Per-user install into `%LOCALAPPDATA%\Programs\plannudge` (the folder name comes from the
  package name; the installer lets you pick another folder); **no administrator rights**, no
  service, no driver.
- Adds the standard Windows uninstall entry, a **Start menu folder** (`PlanNudge`, or
  `PlanNudge 计划提醒` in the Chinese build) containing the app shortcut and an
  **Uninstall PlanNudge** / **卸载 计划提醒** shortcut, and the desktop shortcut if you tick it.
- Does **not** touch your browser, your other apps, or your personal files.
- Copies the full texts of the MIT licence, the third-party notices, the privacy policy and the
  end user licence agreement to `resources\legal\` inside the install folder, so you can read
  them offline without visiting any website. Inside the app, **Settings → Legal** (also
  **tray → Legal information**) opens the same files in a read-only reader.

### Uninstalling

Three equivalent entry points; all of them remove the program files, both shortcuts and the
registry entries:

1. **Settings → Apps → Installed apps** → *PlanNudge* → *Uninstall*.
2. **Start menu → PlanNudge → Uninstall PlanNudge**.
3. Inside the app: **Settings → Uninstall PlanNudge…** (or **tray → Uninstall PlanNudge…**).
   It shows three buttons — *Cancel*, *Uninstall and keep my plans*, *Uninstall and delete all
   data* — then quits the app and hands over to the same NSIS uninstaller a few seconds later,
   so the running `.exe` is not locked while the uninstaller deletes it.

The uninstaller **keeps** `%APPDATA%\PlanNudge\data\` on purpose (so a mistake does not delete
your plans); only the in-app entry lets you delete it at the same time. For a full manual reset,
remove that folder after uninstalling.

### If your antivirus flags it

Unsigned Electron installers are occasionally flagged by heuristic engines. Before assuming a
false positive, check the hash (above). If it matches, you can:

1. Report the false positive to your vendor (Microsoft, 360, Huorong, Tencent PC Manager all
   have submission forms) and mention it in a GitHub issue so it can be tracked.
2. Build from source instead — `npm install && npm run dist:en` in a clone of this repository
   produces a byte-different installer you built yourself (`dist:zh` builds the Chinese UI).

### Runtime behaviour worth knowing

- The app requests **no network access**. You can verify this with any firewall or
  `Get-NetTCPConnection` while it runs.
- It writes exactly one data file: `%APPDATA%\PlanNudge\data\store.json`.
- "Launch at login" is opt-in and writes a single `HKCU\...\Run` value.
- It never shows Windows toast notifications, so nothing accumulates in the notification
  centre.

### Unofficial builds

Only these two places publish official builds:

- <https://github.com/BluePod-CangXia/PlanNudge/releases> (English, English-first repo)
- <https://bluepod.com.cn/plannudge.html> (中文版 download page)

Anything else — mirror sites, file hosts, "cracked"/"portable" repacks — is **not ours**. A
fork is legal under the MIT License, but we cannot vouch for it. See `TRADEMARK.md`.

---

## 中文

### 为什么安装时会出现「Windows 已保护你的电脑」

安装包**没有购买商业代码签名证书**（约 ¥1,000–2,000/年，本项目无收入）。Windows 对一个
没见过的新文件就会弹这个提示。它表示「发布者未知」，不等于「已确认是病毒」，但**不要凭感
觉信任**——请核对文件哈希。

### 校验下载

每个版本的发布说明里都有安装包的 SHA-256：

```powershell
Get-FileHash .\PlanNudge-1.1.0-zh-CN-Setup.exe -Algorithm SHA256 | Format-List
```

输出必须与发布说明完全一致。不一致就删掉，只从
<https://github.com/BluePod-CangXia/PlanNudge/releases/latest> 或 <https://bluepod.com.cn/plannudge.html> 重新下载，
**不要运行其他来源的安装包**。

### 安装程序做了什么

- 按当前用户安装到 `%LOCALAPPDATA%\Programs\plannudge`（目录名取自 package.json 的 name，安装时
  可以改到你想要的目录），**不需要管理员权限**，不装服务、不装驱动。
- 写入 Windows 常规卸载项；开始菜单里建一个 `PlanNudge 计划提醒` 文件夹，里面放程序本体和
  「卸载 计划提醒」快捷方式；桌面快捷方式按你的勾选创建。
- **不碰**浏览器、其他软件和个人文件。
- 安装目录下的 `resources\legal\` 里有 MIT 许可证、第三方声明、隐私政策、用户协议的完整文本，
  离线可查，不需要访问任何网站。在应用里也可以点「设置 → 法律信息」（或托盘菜单「法律信息」）
  直接读同一批文件。

### 卸载

三个入口效果相同，都会删掉程序文件、快捷方式和注册表项：

1. **设置 → 应用 → 已安装的应用** 里找到 *计划提醒*（PlanNudge）→ *卸载*；
2. **开始菜单 → PlanNudge 计划提醒 → 卸载 计划提醒**；
3. 应用内 **设置 → 卸载本程序…**（或托盘菜单「卸载计划提醒…」）——弹窗有三项：「取消」「卸载并
   保留计划数据」「卸载并删除全部数据」；选好后程序先自己退出，几秒后再启动卸载程序，否则
   exe 被占用删不掉。

卸载程序**默认保留** `%APPDATA%\PlanNudge\data\`（避免误卸载丢计划）；只有从应用内卸载才能
勾选一起删除。想彻底手动清理，卸载完再把该文件夹删掉即可。

### 杀毒软件报毒怎么办

未签名的 Electron 安装包偶尔会被启发式引擎误报。先按上面的方法核对哈希；一致的话可以：

1. 向杀软厂商提交误报（微软、360、火绒、腾讯电脑管家都有提交入口），并在 GitHub issue 里
   记一笔，方便后续跟踪；
2. 或直接自己编译——在本仓库执行 `npm install && npm run dist:zh`（中文界面）或 `dist:en`
   （英文界面），得到你自己构建的安装包。

### 运行时行为

- 程序**不访问网络**；运行时可以用防火墙或 `Get-NetTCPConnection` 自行验证。
- 只写一个数据文件：`%APPDATA%\PlanNudge\data\store.json`。
- 「开机自动启动」默认关闭，开启后只写一条 `HKCU\...\Run` 启动项。
- 不使用 Windows 系统通知，右下角通知中心不会留记录。

### 非官方安装包

官方渠道只有两个：

- <https://github.com/BluePod-CangXia/PlanNudge/releases>（英文版，GitHub 为主）
- <https://bluepod.com.cn/plannudge.html>（中文版下载页）

其他镜像站、网盘、所谓「绿色版 / 破解版」**都不是我们发布的**。按 MIT 许可证，别人做分支
是合法的，但我们无法为其担保，详见 `TRADEMARK.md`。
